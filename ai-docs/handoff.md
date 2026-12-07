# Handoff – Wedwise (2026-12-07)

Repo: /home/bree/repos/github.com/Breee/Wedwise. Go chi + SQLite backend, React/TanStack frontend in `web/`.

## Live
- v0.3.41 on https://wachter.wedding and https://test.wachter.wedding.
- ArgoCD repo /home/bree/repos/gitlab.com/corewire/k8s/argocd/apps, files
  `clusters/deimos/workload/julian/julian-wedding{,-test}/app.yaml` (`targetRevision`).

## On main, not released
- 66fd366 Cost planner: `internal/costs`, migration `026_costs.sql`, `/api/costs`
  (couple and admin only), page `web/src/routes/couple/costs.tsx`, nav 'Kosten'.
- b6546de Guest PIN cookie lasts 10 years (`cookieTTL` in `internal/invites/gate.go`).

## Open issues
- #101 Guest sessions: one year, no idle timeout (not started; needs migration 027).
- #102 Release cost planner and guest PIN cookie.
- #103 Check mobile fixes on a real phone.
- #104 Clean up released volumes after the data loss (owner must agree).
- #105 gofmt `internal/invites/store.go`.
- #63 Renovate dependency dashboard.

## Operations
- Keys (data key, session secret, admin password) are GitLab variables in
  `corewire/k8s/argocd/secret-management` (JULIAN_WEDDING_*, JULIAN_KELLERKIND_*). Never generate them:
  losing the data key makes the data unreadable.
- Data volumes have `helm.sh/resource-policy: keep` and ArgoCD `Delete=false,Prune=false`.
- Nightly backup at 03:00 (CronJob `wedwise-backup`, PVC on `longhorn-retain-2`, 14 copies) in
  julian-wedding, julian-wedding-test; same for kellerkind (`kellerkind-backup`).
- Admin password: `kubectl --context deimos-admin -n julian-wedding get secret wedwise -o jsonpath='{.data.admin-password}' | base64 -d`.
- Routing uses `https://api.heigit.org/openrouteservice` (old URL is gone).

## Rules
- Release only when the user says so: tag, wait for the Release workflow, bump both `targetRevision`s,
  check `/api/version` on both sites.
- Stage explicit paths only. `git pull --rebase --autostash` before pushing (Renovate automerges).
- Local data on wedding.local and the invitation lists on the sites are the real guest list: do not send
  replies or change them.
- German UI text via `t('…')`, each string needs an entry in `web/src/locales/en.ts`.
- Untracked `ai-docs/handover.md`, `list.csv`, `list.txt` belong to the user; leave them alone.

## Recipes
- Local: `BASE_URL=https://wedding.local TRUST_PROXY_HEADERS=true ROUTING_API_KEY="$(pass show HEIGIT_KEY|head -1)" docker compose up -d --build --wait`
- Smoke: `cd web && BASE_URL=https://wedding.local SSL_CERT_FILE=../local/certs/ca.crt npx playwright test`
- Login local: couple/couple12345. Phone checks at 390x664.
