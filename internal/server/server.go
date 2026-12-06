// Package server wires the HTTP routes of the application together.
package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/Breee/Wedwise/internal/sealed"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"

	"github.com/Breee/Wedwise/internal/audit"
	"github.com/Breee/Wedwise/internal/auth"
	"github.com/Breee/Wedwise/internal/configuration"
	"github.com/Breee/Wedwise/internal/content"
	"github.com/Breee/Wedwise/internal/contributions"
	"github.com/Breee/Wedwise/internal/costs"
	"github.com/Breee/Wedwise/internal/httpx"
	"github.com/Breee/Wedwise/internal/invites"
	"github.com/Breee/Wedwise/internal/middleware"
	"github.com/Breee/Wedwise/internal/push"
	"github.com/Breee/Wedwise/internal/routing"
	"github.com/Breee/Wedwise/internal/rsvp"
	"github.com/Breee/Wedwise/internal/songs"
	"github.com/Breee/Wedwise/internal/theme"
	"github.com/Breee/Wedwise/internal/tokens"
	"github.com/Breee/Wedwise/internal/twofactor"
	"github.com/Breee/Wedwise/internal/uploads"
	"github.com/Breee/Wedwise/internal/users"
	"github.com/Breee/Wedwise/internal/version"
	"github.com/Breee/Wedwise/web"
)

// Requests per client IP and minute before the endpoint answers 429.
const (
	loginRateLimit = 10
	// A waiting command-line client polls every two seconds.
	deviceRateLimit = 90
	rsvpRateLimit   = 30
	routeRateLimit  = 300
)

// Server holds the application dependencies.
type Server struct {
	cfg    configuration.Config
	db     *sql.DB
	auth   *auth.Service
	router http.Handler
}

// SealedColumns lists every column that is encrypted with the data key.
func SealedColumns() []sealed.Columns {
	columns := append([]sealed.Columns{}, rsvp.SealedColumns...)
	columns = append(columns, contributions.SealedColumns...)
	columns = append(columns, costs.SealedColumns...)
	return append(columns, twofactor.SealedColumns...)
}

// Protect seals every sensitive column with the current data key and returns
// how many values it rewrote. Wrong keys leave the data untouched.
func Protect(ctx context.Context, db *sql.DB, sessionSecret string, box *sealed.Box) (int, error) {
	converted, err := twofactor.ConvertLegacy(ctx, db, sessionSecret, box)
	if err != nil {
		return 0, err
	}
	count, err := box.Protect(ctx, db, SealedColumns())
	return count + converted, err
}

// New creates a fully wired server.
func New(cfg configuration.Config, db *sql.DB) (*Server, error) {
	uploadsDir := cfg.UploadsPath
	if uploadsDir == "" {
		uploadsDir = filepath.Join(filepath.Dir(cfg.DatabasePath), "uploads")
	}
	userStore := users.NewStore(db)
	sessionStore := auth.NewSessionStore(db)
	maxAge, idle, err := cfg.Auth.Timeouts()
	if err != nil {
		return nil, err
	}
	sessionStore.SetTimeouts(maxAge, idle)
	authService := auth.NewService(sessionStore, userStore, cfg.IsProduction(), cfg.BaseURL)
	authService.RequireTwoFactor(cfg.Auth.RequireTwoFactor)
	authService.SetLockouts(auth.NewLockouts(db))
	authService.SetDevices(auth.NewDeviceStore(db), middleware.RateLimit(middleware.NewStoredLimiter(db, "device", deviceRateLimit, time.Minute), cfg.TrustProxy()))

	box, err := sealed.New(cfg.DataKey, cfg.DataKeyPrevious)
	if err != nil {
		return nil, err
	}
	if _, err := Protect(context.Background(), db, cfg.SessionSecret, box); err != nil {
		return nil, fmt.Errorf("protect stored data: %w", err)
	}
	twoFactorStore := twofactor.NewStore(db, box, "Wedwise")
	keys, err := twofactor.NewKeys(db, cfg.BaseURL, cfg.Event.Title)
	if err != nil {
		return nil, err
	}
	twoFactorStore.SetKeys(keys)
	authService.SetSecondFactor(twoFactorStore)
	twoFactorHandler := twofactor.NewHandler(twoFactorStore, authService)

	contributionStore := contributions.NewStore(db, box)
	inviteVault, err := tokens.NewVault(cfg.SessionSecret, "invite-token")
	if err != nil {
		return nil, err
	}
	editVault, err := tokens.NewVault(cfg.SessionSecret, "edit-token")
	if err != nil {
		return nil, err
	}
	rsvpStore := rsvp.NewStore(db, contributionStore, editVault, box)
	contentStore := content.NewStore(db)
	inviteStore := invites.NewStore(db, inviteVault)
	if err := inviteStore.ProtectTokens(context.Background()); err != nil {
		return nil, fmt.Errorf("protect invite tokens: %w", err)
	}
	if err := inviteStore.EnsureCodes(context.Background()); err != nil {
		return nil, fmt.Errorf("invite codes: %w", err)
	}
	if err := rsvpStore.ProtectTokens(context.Background()); err != nil {
		return nil, fmt.Errorf("protect edit tokens: %w", err)
	}
	inviteGate := invites.NewGate(cfg.SessionSecret, cfg.IsProduction())

	userHandler := users.NewHandler(userStore, authService, cfg.BaseURL)
	userHandler.SetPasskeys(keys)
	rsvpHandler := rsvp.NewHandler(rsvpStore, contributionStore, inviteStore, inviteGate,
		middleware.NewStoredLimiter(db, "pin", rsvp.PINFailureLimit, rsvp.PINFailureWindow),
		middleware.NewStoredLimiter(db, "link", rsvp.LinkSubmitLimit, rsvp.LinkSubmitWindow))
	rsvpHandler.SetCodes(middleware.NewStoredLimiter(db, "code", rsvp.CodeFailureLimit, rsvp.CodeFailureWindow), cfg.TrustProxy())
	guestPasskeys, err := rsvp.NewPasskeys(db, cfg.BaseURL, cfg.Event.Title)
	if err != nil {
		return nil, err
	}
	rsvpHandler.SetPasskeys(guestPasskeys)
	userHandler.OnDelete(rsvpStore.DeleteByUser)
	userHandler.OnSetup(func(ctx context.Context, userID int64, name string) error {
		_, err := inviteStore.OwnLink(ctx, userID, name)
		return err
	})
	userHandler.Invitation(func(ctx context.Context, userID int64) (string, error) {
		link, err := inviteStore.LinkOf(ctx, userID)
		if errors.Is(err, invites.ErrNotFound) {
			return "", nil
		}
		return link.Code, err
	})
	rsvpHandler.SetGuests(func(ctx context.Context, name string) (int64, error) {
		handle, err := rsvp.GenerateToken()
		if err != nil {
			return 0, err
		}
		guest, err := userStore.Create(ctx, users.CreateParams{Username: "guest-" + handle[:16], DisplayName: name, Role: auth.RoleGuest})
		return guest.ID, err
	}, authService.StartSession)
	pushService, err := push.NewService(context.Background(), db, cfg.BaseURL)
	if err != nil {
		return nil, err
	}
	pushHandler := push.NewHandler(pushService)
	english := cfg.Event.Language == "en"
	rsvpHandler.OnResponse(func(response rsvp.Response, withContribution bool) {
		title, body := "Neue Rückmeldung", response.ContactName+" hat zugesagt."
		if response.Status != rsvp.StatusYes {
			body = response.ContactName + " hat abgesagt."
		}
		if english {
			title, body = "New response", response.ContactName+" is coming."
			if response.Status != rsvp.StatusYes {
				body = response.ContactName + " cannot come."
			}
		}
		pushService.Notify(push.TopicResponses, push.Message{Title: title, Body: body, URL: "/dashboard"})
		if withContribution {
			title, body = "Neuer Beitrag", response.ContactName+" möchte etwas beitragen."
			if english {
				title, body = "New contribution", response.ContactName+" would like to contribute."
			}
			pushService.Notify(push.TopicContributions, push.Message{Title: title, Body: body, URL: "/witness/dashboard"})
		}
	})
	inviteHandler := invites.NewHandler(inviteStore, authService)
	contributionHandler := contributions.NewHandler(contributionStore, authService)
	costStore := costs.NewStore(db, box)
	costHandler := costs.NewHandler(costStore, authService)
	themes, err := theme.Load(cfg.ThemePath)
	if err != nil {
		return nil, err
	}
	if cfg.UsersPath != "" {
		changed, err := userStore.Seed(context.Background(), cfg.UsersPath)
		if err != nil {
			return nil, err
		}
		if changed > 0 {
			slog.Info("users applied from file", "path", cfg.UsersPath, "changed", changed)
		}
	}
	if cfg.ContentPath != "" {
		applied, err := contentStore.Seed(context.Background(), cfg.ContentPath)
		if err != nil {
			return nil, err
		}
		if applied {
			slog.Info("content applied from file", "path", cfg.ContentPath)
		}
	}
	contentHandler := content.NewHandler(contentStore, authService, cfg.Event, themes)
	routeHandler := routing.NewHandler(cfg.RoutingAPIKey, db)
	contentHandler.OnChange = func(c content.Content) { routeHandler.Warm(mapLegs(c)) }
	if current, err := contentStore.Get(context.Background()); err == nil {
		contentHandler.OnChange(current)
	}

	auditStore := audit.NewStore(db)
	authService.SetRecorder(auditStore)
	auditHandler := audit.NewHandler(auditStore, authService)

	loginLimit := middleware.RateLimit(middleware.NewStoredLimiter(db, "login", loginRateLimit, time.Minute), cfg.TrustProxy())
	rsvpLimit := middleware.RateLimit(middleware.NewStoredLimiter(db, "rsvp", rsvpRateLimit, time.Minute), cfg.TrustProxy())
	routeLimit := middleware.RateLimit(middleware.NewStoredLimiter(db, "route", routeRateLimit, time.Minute), cfg.TrustProxy())

	spa, err := spaHandler()
	if err != nil {
		return nil, err
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Logging)
	if cfg.IsProduction() && cfg.TrustProxy() {
		r.Use(middleware.HTTPSOnly)
	}
	r.Use(middleware.SecurityHeaders(cfg.ImageHosts))
	r.Use(middleware.LimitBody)
	r.Use(chimiddleware.Compress(5, "text/html", "text/css", "text/javascript", "application/javascript",
		"application/json", "application/manifest+json", "image/svg+xml"))
	r.Use(authService.Authenticate)
	r.Use(authService.CSRF)

	r.Get("/healthz", healthz)
	r.Get("/api/version", func(w http.ResponseWriter, _ *http.Request) {
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"version": version.Version})
	})
	r.Get("/readyz", readyz(db))
	r.Get("/manifest.webmanifest", manifestHandler(cfg.Event))

	r.Route("/api", func(api chi.Router) {
		api.Use(middleware.NoStore)
		api.Mount("/auth", authService.Routes(loginLimit))
		api.Mount("/setup", userHandler.SetupRoutes(loginLimit))
		api.Mount("/rsvp", rsvpHandler.PublicRoutes(rsvpLimit))
		api.Get("/push/key", pushHandler.Key)
		api.Get("/messages", pushHandler.Messages)
		api.With(rsvpLimit).Post("/push/subscriptions", pushHandler.Subscribe)
		api.With(rsvpLimit).Post("/push/status", pushHandler.Status)
		api.Get("/content/public", contentHandler.PublicHandler)
		api.Get("/themes", contentHandler.ThemesHandler)
		api.With(routeLimit).Method(http.MethodGet, "/route", routeHandler)
		api.With(routeLimit).Get("/route/stop", routeHandler.Stop)
		api.With(routeLimit).Get("/route/line", routeHandler.Line)
		songSearch := songs.NewHandler()
		api.With(routeLimit).Method(http.MethodGet, "/songs", songSearch)
		api.With(routeLimit).Get("/songs/cover", songSearch.Cover)

		api.Group(func(protected chi.Router) {
			protected.Use(authService.RequireAuth)
			protected.Use(auditStore.Middleware)
			protected.Mount("/audit-log", auditHandler.Routes())
			protected.Mount("/contributions", contributionHandler.Routes())
			protected.Mount("/costs", costHandler.Routes())
			protected.Mount("/content", contentHandler.Routes())
			protected.Mount("/users", userHandler.Routes())
			protected.Mount("/account/2fa", twoFactorHandler.Routes())
			protected.Mount("/account", userHandler.AccountRoutes(loginLimit))
			protected.With(authService.RequirePermission(auth.PermUserManage)).
				Delete("/two-factor/{id}", twoFactorHandler.Reset)
			protected.Mount("/invite-links", inviteHandler.Routes())
			protected.With(authService.RequirePermission(auth.PermRSVPRead)).
				Get("/rsvp-summary", rsvpHandler.SummaryHandler)
			protected.With(authService.RequirePermission(auth.PermContentWrite)).
				Method(http.MethodPost, "/uploads", uploads.NewHandler(uploadsDir))
			protected.Mount("/responses", rsvpHandler.StaffRoutes(authService))
			protected.With(authService.RequirePermission(auth.PermContentWrite), routeLimit).
				Get("/places", routeHandler.Places)
			protected.With(authService.RequirePermission(auth.PermContentWrite), routeLimit).
				Get("/places/nearby", routeHandler.Nearby)
			protected.With(authService.RequirePermission(auth.PermContentWrite)).
				Post("/push/broadcast", pushHandler.Broadcast)
			protected.With(authService.RequirePermission(auth.PermContentWrite)).
				Delete("/messages/{id}", pushHandler.DeleteMessage)
		})

		api.NotFound(func(w http.ResponseWriter, r *http.Request) {
			httpx.NotFound(w, "The requested API endpoint does not exist.")
		})
	})

	r.Handle(uploads.URLPrefix+"*", http.StripPrefix(uploads.URLPrefix, imagesHandler(uploadsDir)))
	if cfg.ImagesPath != "" {
		r.Handle("/images/*", http.StripPrefix("/images/", imagesHandler(cfg.ImagesPath)))
	}

	r.NotFound(spa)

	return &Server{cfg: cfg, db: db, auth: authService, router: r}, nil
}

// Handler returns the root HTTP handler.
func (s *Server) Handler() http.Handler { return s.router }

func healthz(w http.ResponseWriter, _ *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func readyz(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := db.PingContext(r.Context()); err != nil {
			httpx.WriteError(w, http.StatusServiceUnavailable, "unavailable", "The database is not reachable.")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]string{"status": "ready"})
	}
}

// spaHandler serves the embedded single page application with index fallback.
func spaHandler() (http.HandlerFunc, error) {
	dist, err := web.DistFS()
	if err != nil {
		return nil, err
	}
	fileServer := http.FileServer(http.FS(dist))

	index, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		// The frontend has not been built yet; serve a minimal placeholder so
		// that the API stays usable during development.
		index = []byte(placeholderIndex)
	}

	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			httpx.WriteError(w, http.StatusMethodNotAllowed, httpx.CodeBadRequest, "Method not allowed.")
			return
		}

		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name != "" && name != "." {
			if file, err := dist.Open(name); err == nil {
				info, statErr := file.Stat()
				_ = file.Close()
				if statErr == nil && !info.IsDir() {
					// Files under assets/ carry a hash in their name and never change.
					if strings.HasPrefix(name, "assets/") {
						w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					}
					fileServer.ServeHTTP(w, r)
					return
				}
			}
		}

		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write(index)
	}, nil
}

const placeholderIndex = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Wedwise</title>
  </head>
  <body>
    <h1>Wedwise</h1>
    <p>The frontend has not been built yet. Run <code>make build</code> to build it.</p>
  </body>
</html>
`

// imagesHandler serves files from dir without directory listings.
func imagesHandler(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "" || strings.HasSuffix(r.URL.Path, "/") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		files.ServeHTTP(w, r)
	})
}

// mapLegs lists the routes the public maps ask for, so they can be looked up
// before the first visitor arrives.
//
// Guests staying further away walk to a stop of the line that serves the
// venue; board and boardFrom name those lookups.
func mapLegs(c content.Content) (legs []routing.Leg, board *routing.Boarding, boardFrom [][2]float64) {
	venue := [2]float64{c.Travel.Lng, c.Travel.Lat}
	if venue == [2]float64{} {
		return nil, nil, nil
	}
	var stop *[2]float64
	for _, s := range c.Travel.Stops {
		if s.Kind == "parking" {
			continue
		}
		point := [2]float64{s.Lng, s.Lat}
		if stop == nil {
			stop = &point
			board = &routing.Boarding{Kind: s.Kind, Line: s.Line, To: point}
		}
		legs = append(legs, routing.Leg{Profile: "foot", From: point, To: venue})
	}
	for _, h := range c.Accommodation.Hotels {
		from := [2]float64{h.Lng, h.Lat}
		for _, profile := range []string{"foot", "bike", "car"} {
			legs = append(legs, routing.Leg{Profile: profile, From: from, To: venue})
		}
		if stop != nil {
			boardFrom = append(boardFrom, from)
		}
	}
	return legs, board, boardFrom
}
