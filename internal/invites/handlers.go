package invites

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/Breee/Wedwise/internal/auth"
	"github.com/Breee/Wedwise/internal/httpx"
)

// Handler exposes the protected invite link management endpoints.
type Handler struct {
	store *Store
	auth  *auth.Service
}

// NewHandler creates an invite link handler.
func NewHandler(store *Store, authService *auth.Service) *Handler {
	return &Handler{store: store, auth: authService}
}

type pinRequest struct {
	PIN string `json:"pin"`
}

type nameRequest struct {
	Persons    []Person `json:"persons"`
	Salutation string   `json:"salutation"`
}

type activeRequest struct {
	Active bool `json:"active"`
}

type limitRequest struct {
	MaxResponses int `json:"maxResponses"`
}

// Routes returns the management routes; all require invite.manage.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.Use(h.auth.RequirePermission(auth.PermInviteManage))
	r.Get("/", h.list)
	r.Post("/", h.create)
	r.Put("/{id}/pin", h.setPIN)
	r.Put("/{id}/name", h.setName)
	r.Put("/{id}/active", h.setActive)
	r.Put("/{id}/limit", h.setLimit)
	r.Put("/{id}/user", h.setUser)
	r.Put("/{id}/sent", h.setSent)
	r.Get("/accounts", h.accounts)
	r.Post("/{id}/regenerate", h.regenerate)
	r.Delete("/{id}", h.delete)
	return r
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	links, err := h.store.List(r.Context())
	if err != nil {
		httpx.Internal(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"links": links})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	// Without a body this is an open link, with persons an invitation.
	var req nameRequest
	if r.ContentLength != 0 && !httpx.DecodeJSON(w, r, &req) {
		return
	}
	var link Link
	var err error
	if len(req.Persons) > 0 {
		link, err = h.store.CreateFor(r.Context(), req.Persons, req.Salutation)
	} else {
		link, err = h.store.Create(r.Context())
	}
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, link)
}

func (h *Handler) setPIN(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req pinRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetPIN(r.Context(), id, req.PIN)
	h.respond(w, link, err)
}

func (h *Handler) setName(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req nameRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetPersons(r.Context(), id, req.Persons, req.Salutation)
	h.respond(w, link, err)
}

func (h *Handler) setActive(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req activeRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetActive(r.Context(), id, req.Active)
	h.respond(w, link, err)
}

func (h *Handler) setLimit(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req limitRequest
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetMaxResponses(r.Context(), id, req.MaxResponses)
	h.respond(w, link, err)
}

func (h *Handler) setSent(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req struct {
		Sent bool `json:"sent"`
	}
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetSent(r.Context(), id, req.Sent)
	h.respond(w, link, err)
}

func (h *Handler) accounts(w http.ResponseWriter, r *http.Request) {
	accounts, err := h.store.Accounts(r.Context())
	if err != nil {
		httpx.Internal(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"accounts": accounts})
}

func (h *Handler) setUser(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	var req struct {
		UserIDs []int64 `json:"userIds"`
	}
	if !httpx.DecodeJSON(w, r, &req) {
		return
	}
	link, err := h.store.SetUsers(r.Context(), id, req.UserIDs)
	h.respond(w, link, err)
}

func (h *Handler) regenerate(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	link, err := h.store.Regenerate(r.Context(), id)
	h.respond(w, link, err)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	id, ok := parseID(w, r)
	if !ok {
		return
	}
	if err := h.store.Delete(r.Context(), id); err != nil {
		writeError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) respond(w http.ResponseWriter, link Link, err error) {
	if err != nil {
		writeError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, link)
}

func parseID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := httpx.ParseID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.BadRequest(w, "Invalid invite link id.")
		return 0, false
	}
	return id, true
}

func writeError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.NotFound(w, "Invite link not found.")
	case errors.Is(err, ErrValidation):
		httpx.BadRequest(w, err.Error())
	default:
		httpx.Internal(w, err)
	}
}
