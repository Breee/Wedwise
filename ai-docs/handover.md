# Handover – Wedwise

Repo: /home/bree/repos/github.com/Breee/Wedwise (Go chi + SQLite backend, React/TanStack frontend in `web/`). Test site https://test.wachter.wedding runs v0.3.10 (ArgoCD repo /home/bree/repos/gitlab.com/corewire/k8s/argocd/apps, file clusters/deimos/workload/julian-wedding-test/app.yaml, `targetRevision`).

## Uncommitted work (tests and build green, not yet committed)
- One dashboard for every role: `web/src/routes/me.tsx` with tabs Meine Antwort / Rückmeldungen / Essen / Musik / Beiträge, shown by permission (the couple never sees Beiträge). There is a toggle between tabs and a single page, stored in localStorage `wedwise:dashboard-layout`. The old couple/witness dashboard routes are deleted, and the AppNav 'Dashboard' links point to /me.
- 'Konto löschen': `DELETE /api/account/` (returns 409 `last_admin` for the only admin and also deletes the user's own responses). Covered by test TestDeleteOwnAccount; the link is in me.tsx.

## User's instruction: "After that create all issues, then fix everything"
Create GitHub issues (Breee/Wedwise, fitting milestone) and fix each one with a commit message containing `Closes #N`:
1. Unified dashboard + Konto löschen – commit the work above.
2. The user asked: "if i do a setup of a user, why am i not immediately logged in?" Fix: after the setup link is redeemed (`web/src/routes/setup.$token.tsx` + the users setup handler), start a session (`authService.StartSession`) and go to /me.
3. Setup page wording 'Anmelden per Face ID, Fingerabdruck oder Geräte-PIN' (setup.$token.tsx ~L79) → neutral passkey wording.
4. Update README and docs/threat-model.md for: guest accounts, passkey-first sign-in, the one dashboard, account deletion.
5. Full mobile review of all pages, including keyboard behaviour.

## Decisions
- Guests sign in with a passkey only (no email, no password).
- Every role lands on /me.
- Release only when the user says so.

## Recipes
- Rebuild: `cd web && npx vite build && npx tsc --noEmit; ROUTING_API_KEY="$(pass show HEIGIT_KEY | head -1)" BASE_URL=https://wedding.local TRUST_PROXY_HEADERS=true docker compose --profile https up -d --build --wait`
- If https://wedding.local/healthz returns 000: `docker compose --profile https up -d --force-recreate traefik`
- mDNS: `ip=$(hostname -I | awk '{print $1}'); kill $(cat local/certs/mdns.pid); (setsid avahi-publish -a -R wedding.local $ip >/dev/null 2>&1 & echo $! > local/certs/mdns.pid)`
- Smoke test: `cd web && BASE_URL=https://wedding.local npx playwright test`
- gosec: `go run github.com/securego/gosec/v2/cmd/gosec@latest -quiet -color=false -severity high -confidence medium -exclude=G703 -exclude-dir web ./...`
- Before pushing: `git pull --rebase --autostash` (Renovate automerges into main).
- Logins: admin/admin12345, couple/couple12345, witness/witness12345. Invite link token: EoiqVTTXFYEqD6kxT54EZQ.
- Do not read screenshots into the chat (causes the 'media strings must be base64' error); check pages via DOM text.
- Release: tag `v0.3.N` → watch the Release workflow (`gh run rerun --failed` once if needed) → bump `targetRevision` in the ArgoCD repo, commit, push → poll /api/version.
