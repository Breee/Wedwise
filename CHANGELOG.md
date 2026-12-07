# Changelog

## 1.0.0 — 2026-12-07

First stable release. Everything below is included.

### Guests
- Wedding page: hero, schedule, location, FAQ, add-to-calendar, news feed ("Neuigkeiten").
- Installable web app (home screen); the response is remembered and can be edited later.
- Invite links with optional PIN and a six-character code for `/join-us`; an invitation can carry
  the names of its people and greets them by name. Opening it shows a night scene where fireflies
  write the couple's names.
- Reply form: one question per page, per household, diet and allergy suggestions, music wishes,
  summary before sending; a half-filled answer survives a reload. Passkey to change the answer
  later or on another device.
- Guests stay signed in for one year without idle timeout; a PIN proof lasts ten years and ends
  when the PIN changes.
- Push notifications for announcements (opt-in).
- Arrival and stay maps (MapLibre, OpenFreeMap): stops, parking, walking routes, hotels with
  price tier, filters and pre-filled Booking.com links.
- Programme contributions offered with the reply.

### Couple
- Dashboard with tabs: own answer, responses, food, music.
- Invitations: add one by one or edit the whole list as text (one line per invitation, details
  in brackets, e.g. `Mia (w, Kind 6, vegetarisch, Nüsse)`, `+1`); diet and allergies per person;
  message template to copy.
- Content editor ("Inhalte"): texts, greeting template, theme, heading font and name animation
  with live preview.
- Broadcast messages to all guests (news feed and push).
- Cost planner: costs by category (13 standard ones), total and bars per category.
- Push for new responses, per device.

### Witnesses
- Contributions board (Kanban) and schedule planning; the couple does not see it.

### Admin and security
- Users and roles (admin, couple, witness, guest), no public sign-up, one-time setup links.
- Argon2id passwords, TOTP two-factor with recovery codes, passkeys/WebAuthn, mandatory second
  factor per role (`REQUIRE_TWO_FACTOR`).
- Sessions: hashed ids, `__Host-` cookie, SameSite=Strict, staff 24 h max and 2 h idle, device
  list with remote sign-out.
- Guest data, TOTP secrets, costs and backups encrypted with the data key.
- Rate limits, login lockout, Origin check, audit log.
- Command-line client `wedwise` (device login, status, content export/import).

### Operations
- One Go binary with the embedded frontend, state in one SQLite file, automatic migrations.
- Consistent online backup (`wedding backup`), Docker image and Helm chart.
- Themes as YAML files.
