# Repository & CI Setup Guide

One-time setup for building and publishing the `werewolfboy13/logger` Docker image from GitHub Actions on a self-hosted runner.

## 1. Create the public Docker Hub repository

1. Sign in to [Docker Hub](https://hub.docker.com/) under `werewolfboy13`.
2. Create a **public** repository named `logger` (`werewolfboy13/logger`). Public visibility lets self-hosters pull images anonymously without logging in.
3. Under **Account Settings → Personal access tokens**, create a token with **Read & Write** access (scoped to `werewolfboy13/logger` if available, plus pull access to `dhi.io` Docker Hardened Images).

## 2. Enable GitHub Actions and protect the self-hosted runner

In GitHub (**Settings → Actions → General**):

1. Enable Actions for the repository.
2. Under **Fork pull request workflows from outside collaborators**, select **Require approval for all outside collaborators**. This prevents untrusted fork PRs (which could edit `.github/workflows/ci.yaml`) from ever running on the self-hosted runner.
3. Under **Workflow permissions**, keep **Read repository contents and packages permissions** (the workflow never needs write access to the repository).

## 3. Add repository secrets and variables

In GitHub (**Settings → Secrets and variables → Actions**):

### Secrets

| Name | Value |
|---|---|
| `DOCKERHUB_USERNAME` | `werewolfboy13` |
| `DOCKERHUB_TOKEN` | The Docker Hub personal access token from step 1 |

### Variables

| Name | Value | Purpose |
|---|---|---|
| `BUILD_RUNNER` | Label of your self-hosted runner (e.g. `linux-build`) | Without this variable, all CI jobs are skipped safely. |
| `IMAGE_NAME` | `werewolfboy13/logger` | Docker Hub target for `publish-edge` and `release`. Without this variable, no images are pushed. |

## 4. Self-hosted runner requirements

- Linux `x86_64` runner registered with both the default `self-hosted` label and the label set in `BUILD_RUNNER`.
- Docker Engine with `docker-buildx-plugin` installed **system-wide** (not only under `~/.docker/cli-plugins`), because CI sets `DOCKER_CONFIG="$RUNNER_TEMP/docker"` so logins never touch `~/.docker/config.json`.
- If a build job is killed mid-run, remove any leftover Buildx builder container/volume named `buildx_buildkit_logger-ci-*`, `buildx_buildkit_logger-edge-*`, or `buildx_buildkit_logger-release-*`:

  ```bash
  docker ps -a --filter "name=buildx_buildkit_logger-"
  docker rm -f <container>
  docker volume ls --filter "name=buildx_buildkit_logger-"
  docker volume rm <volume>
  ```

## 5. What CI builds and publishes

| Event | Jobs | Platforms | Published Docker Hub tags |
|---|---|---|---|
| Pull request (from a branch of this repository opened by owner/member/collaborator) or push to `selfhost-docker` | `test`, `docker` | Runner native | None (build & test only) |
| Push to `development` | `test`, `publish-edge` | `linux/amd64`, `linux/arm64` | `:edge`, `:sha-<7chars>` (with SBOM & provenance) |
| Push tag `vX.Y.Z` (`X >= 3`) | `test`, `release` | `linux/amd64`, `linux/arm64` | `:X.Y.Z`, `:X.Y`, `:latest`, `:sha-<7chars>` (with SBOM & provenance) |
| Push prerelease tag `vX.Y.Z-rc.1` | `test`, `release` | `linux/amd64`, `linux/arm64` | `:X.Y.Z-rc.1`, `:sha-<7chars>` (`:X.Y` and `:latest` do not move) |

## 6. Cutting a release

1. Merge `selfhost-docker` into `development` and wait for `publish-edge` to go green.
2. Tag and push the release:

   ```bash
   git checkout development && git pull
   git tag v3.4.0
   git push origin v3.4.0
   ```

3. Once `release` completes, verify anonymous pulls work without a Docker Hub login:

   ```bash
   DOCKER_CONFIG="$(mktemp -d)" docker pull werewolfboy13/logger:3.4.0
   ```
