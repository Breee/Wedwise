package costs

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/Breee/Wedwise/internal/auth"
	"github.com/Breee/Wedwise/internal/httpx"
)

// Handler exposes cost endpoints for the couple and admins.
type Handler struct {
	store *Store
	auth  *auth.Service
}

// NewHandler creates a cost handler.
func NewHandler(store *Store, authService *auth.Service) *Handler {
	return &Handler{store: store, auth: authService}
}

// Routes mounts the cost endpoints.
func (h *Handler) Routes() http.Handler {
	r := chi.NewRouter()
	r.With(h.auth.RequirePermission(auth.PermCostRead)).Get("/", h.list)
	r.With(h.auth.RequirePermission(auth.PermCostManage)).Post("/", h.create)
	r.With(h.auth.RequirePermission(auth.PermCostManage)).Put("/{id}", h.update)
	r.With(h.auth.RequirePermission(auth.PermCostManage)).Delete("/{id}", h.remove)
	return r
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	all, err := h.store.List(r.Context())
	if err != nil {
		httpx.Internal(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"costs": all, "categories": Categories})
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var in Input
	if !httpx.DecodeJSON(w, r, &in) {
		return
	}
	c, err := h.store.Create(r.Context(), in)
	if err != nil {
		WriteStoreError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusCreated, c)
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := httpx.ParseID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.BadRequest(w, "Invalid cost id.")
		return
	}
	var in Input
	if !httpx.DecodeJSON(w, r, &in) {
		return
	}
	c, err := h.store.Update(r.Context(), id, in)
	if err != nil {
		WriteStoreError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, c)
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	id, err := httpx.ParseID(chi.URLParam(r, "id"))
	if err != nil {
		httpx.BadRequest(w, "Invalid cost id.")
		return
	}
	if err := h.store.Delete(r.Context(), id); err != nil {
		WriteStoreError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// WriteStoreError maps store errors to API responses.
func WriteStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.NotFound(w, "Cost not found.")
	case errors.Is(err, ErrValidation):
		httpx.BadRequest(w, err.Error())
	default:
		httpx.Internal(w, err)
	}
}
