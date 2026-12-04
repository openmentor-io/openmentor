#!/bin/bash
set -e

# ============================================================================
# OpenMentor Production Deployment Script
# ============================================================================
# Deploys from a workstation to the production VM.
#
#   ./deploy.sh [targets...] [options]
#
# Targets (default: frontend backend):
#   frontend   build ../web, push, roll the frontend container
#   backend    build ../api, push, roll migrate + backend + worker
#              (one image, three services; migrate runs before backend/worker
#              start via depends_on: service_completed_successfully)
#   infra      rsync this infra/ directory to /opt/openmentor/infra on the VM
#              (excluding .env*, logs/, alloy-secrets/) and converge
#              compose-level changes with `up -d --remove-orphans`
#   all        frontend backend infra
#
# Options:
#   --tag TAG    use TAG for built images instead of the git commit SHA
#   --yes, -y    skip the confirmation prompt
#   --dry-run    print the deployment plan and exit without doing anything
#   --staging    deploy to the staging VM (VM_SSH_*_STAGING + DOMAIN_STAGING)
#   -h, --help   show help
#
# Bind-mount trap (infra target): `docker compose up -d` only reacts to
# compose-level changes (image tags, service definitions, env). Config that
# reaches a container through a bind-mounted FILE changes on disk without
# compose noticing. Inventory of file bind mounts in docker-compose.yml:
#   - alloy      <- ./alloy/config.alloy        (restart needed on change)
#   - alloy      <- ./alloy-secrets/            (runtime state written by this
#                                                script, never rsynced)
#   - postgres-backup is BUILT on the VM from ./postgres-backup/ (a rebuild,
#                                                not a restart, on change)
#   - traefik has no file-based config (all static config is command flags,
#     dynamic config is docker labels) — compose convergence covers it.
# The infra target detects changed files via `rsync --checksum
# --itemize-changes` and restarts/rebuilds exactly the affected services.
#
# Postgres note: bumping the pinned postgres image recreates the container
# safely — data lives in the external volume `openmentor-postgres-data`
# (minor/patch versions only; MAJOR upgrades follow
# ../docs/runbooks/postgres-backup-restore.md).
# ============================================================================

# Color codes for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

usage() {
    echo "Usage: $0 [targets...] [options]"
    echo ""
    echo "Targets (default: frontend backend):"
    echo "  frontend           Build + push + deploy the frontend image"
    echo "  backend            Build + push + deploy the backend image (backend/worker/migrate)"
    echo "  infra              Sync infra/ to the VM and converge compose-level changes"
    echo "  all                frontend backend infra"
    echo ""
    echo "Options:"
    echo "  --tag TAG          Use TAG for built images instead of the git commit SHA"
    echo "  --yes, -y          Skip the confirmation prompt"
    echo "  --dry-run          Print the deployment plan and exit"
    echo "  --staging          Deploy to the staging VM (VM_SSH_*_STAGING + DOMAIN_STAGING)"
    echo "  -h, --help         Show this help message"
    echo ""
    echo "Services not being deployed keep their currently deployed image tags."
}

# --------------------------------------------------------------------------
# Parse command line arguments
# --------------------------------------------------------------------------
DEPLOY_FRONTEND=false
DEPLOY_BACKEND=false
DEPLOY_INFRA=false
TARGETS_GIVEN=false
TAG_OVERRIDE=""
SKIP_CONFIRM=false
DRY_RUN=false
STAGING=false

while [[ $# -gt 0 ]]; do
    case $1 in
        frontend)
            DEPLOY_FRONTEND=true; TARGETS_GIVEN=true; shift ;;
        backend)
            DEPLOY_BACKEND=true; TARGETS_GIVEN=true; shift ;;
        infra)
            DEPLOY_INFRA=true; TARGETS_GIVEN=true; shift ;;
        all)
            DEPLOY_FRONTEND=true; DEPLOY_BACKEND=true; DEPLOY_INFRA=true
            TARGETS_GIVEN=true; shift ;;
        --tag)
            if [ -z "$2" ]; then
                echo -e "${RED}❌ --tag requires a value${NC}"; exit 1
            fi
            TAG_OVERRIDE="$2"; shift 2 ;;
        --yes|-y)
            SKIP_CONFIRM=true; shift ;;
        --dry-run)
            DRY_RUN=true; shift ;;
        --staging)
            STAGING=true; shift ;;
        -h|--help)
            usage; exit 0 ;;
        *)
            echo -e "${RED}Unknown target/option: $1${NC}"
            echo "Use --help for usage information"
            exit 1 ;;
    esac
done

# Default targets: frontend backend
if [ "$TARGETS_GIVEN" = false ]; then
    DEPLOY_FRONTEND=true
    DEPLOY_BACKEND=true
fi

# --------------------------------------------------------------------------
# Configuration (frontend/backend are sibling directories of infra/ in the
# openmentor monorepo)
# --------------------------------------------------------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRONTEND_DIR="$SCRIPT_DIR/../web"
BACKEND_DIR="$SCRIPT_DIR/../api"
REMOTE_INFRA_DIR="/opt/openmentor/infra"

# Load environment variables. .env.production may be a regular file or a named
# pipe (1Password Environments mounts it as a FIFO, for which -f is false), so
# test readability and read it exactly once: every read of the pipe is served
# afresh by 1Password, and the copy below is what the rest of the script uses.
ENV_FILE="$SCRIPT_DIR/.env.production"
if [ ! -r "$ENV_FILE" ]; then
    echo -e "${RED}❌ Error: .env.production file not found${NC}"
    echo -e "${YELLOW}💡 Please create .env.production with your production configuration${NC}"
    echo ""
    echo "Required variables:"
    echo "  - ECR_REGISTRY (<account-id>.dkr.ecr.<region>.amazonaws.com)"
    echo "  - AWS_REGION"
    echo "  - VM_SSH_HOST"
    echo "  - VM_SSH_USER"
    echo "  - VM_SSH_KEY_FILE (optional; omit to use your ssh agent, e.g. 1Password)"
    echo "  - DOMAIN"
    echo ""
    echo "Copy from template:"
    echo "  cp .env.production.example .env.production"
    echo "  # Then edit .env.production with your production values"
    exit 1
fi

source "$SCRIPT_DIR/version"

ENV_PRODUCTION=$(cat "$ENV_FILE")
if [ -z "$ENV_PRODUCTION" ]; then
    echo -e "${RED}❌ Error: .env.production is empty (is 1Password unlocked?)${NC}"
    exit 1
fi
# eval rather than `source <(...)`: macOS's bash 3.2 sources nothing from a
# process substitution.
eval "$ENV_PRODUCTION"

# Validate required variables. The domain is required because step 9/9's probe
# is the only check that traverses Traefik; refuse now, not after the push.
REQUIRED_VARS=(
    "ECR_REGISTRY"
    "AWS_REGION"
    "VM_SSH_HOST"
    "VM_SSH_USER"
    "DOMAIN"
    # VM_SSH_KEY_FILE is optional: unset = authenticate via your ssh agent
)

if [ "$STAGING" = true ]; then
    REQUIRED_VARS=(
        "ECR_REGISTRY"
        "AWS_REGION"
        "VM_SSH_HOST_STAGING"
        "VM_SSH_USER_STAGING"
        "DOMAIN_STAGING"
        # VM_SSH_KEY_FILE_STAGING is optional (ssh agent)
    )
fi

# Everything downstream uses the _-prefixed target, never the raw production
# variable — otherwise a --staging run probes and reports production's host.
_VM_SSH_HOST="$VM_SSH_HOST"
_VM_SSH_USER="$VM_SSH_USER"
_VM_SSH_KEY_FILE="${VM_SSH_KEY_FILE:-}"
_DOMAIN="$DOMAIN"
_DEPLOYMENT_NAME=production

if [ "$STAGING" = true ]; then
    _VM_SSH_HOST="$VM_SSH_HOST_STAGING"
    _VM_SSH_USER="$VM_SSH_USER_STAGING"
    _VM_SSH_KEY_FILE="${VM_SSH_KEY_FILE_STAGING:-}"
    _DOMAIN="${DOMAIN_STAGING:-}"
    _DEPLOYMENT_NAME=staging
    # The "deploying to STAGING" warning is printed below, after the required-var
    # check, so it can name the domain it resolved to as well as the SSH target.
fi

for var in "${REQUIRED_VARS[@]}"; do
    if [ -z "${!var}" ]; then
        echo -e "${RED}❌ Error: $var is not set in .env.production${NC}"
        exit 1
    fi
done

if [ "$STAGING" = true ]; then
    echo -e "${YELLOW}⚠️  Deploying to STAGING at $_VM_SSH_HOST (https://$_DOMAIN)${NC}"
    echo -e "${YELLOW}   Only the SSH target and DOMAIN are staging-specific: every other${NC}"
    echo -e "${YELLOW}   runtime value still comes from .env.production.${NC}"
fi

# VM_SSH_KEY_FILE is OPTIONAL: when unset, ssh uses your agent (works with
# the 1Password SSH agent, ssh-agent, etc.). Set it only for file-based keys.
SSH_OPTS=(-o StrictHostKeyChecking=accept-new)
if [ -n "${_VM_SSH_KEY_FILE:-}" ]; then
    if [ ! -f "$_VM_SSH_KEY_FILE" ]; then
        echo -e "${RED}❌ Error: SSH key file not found: $_VM_SSH_KEY_FILE${NC}"
        exit 1
    fi
    SSH_OPTS=(-i "$_VM_SSH_KEY_FILE" "${SSH_OPTS[@]}")
fi

# Generate image tags. Registry: AWS ECR (D19); the host comes from .env
# (ECR_REGISTRY = <account-id>.dkr.ecr.<region>.amazonaws.com).
REGISTRY="$ECR_REGISTRY"
FRONTEND_IMAGE="$REGISTRY/openmentor-frontend"
BACKEND_IMAGE="$REGISTRY/openmentor-backend"

# The monorepo's short commit SHA is the image tag (see DOCKER_TAG_POLICY.md
# — never `latest`). web/ and api/ are part of the monorepo, so the .git
# directory lives at the repo root — resolve HEAD via git -C, with a
# timestamp fallback for non-git exports. --tag overrides.
if [ "$DEPLOY_FRONTEND" = true ]; then
    FRONTEND_GIT_TAG="${TAG_OVERRIDE:-$(git -C "$FRONTEND_DIR" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M%S)}"
fi

if [ "$DEPLOY_BACKEND" = true ]; then
    BACKEND_GIT_TAG="${TAG_OVERRIDE:-$(git -C "$BACKEND_DIR" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d-%H%M%S)}"
fi

# --------------------------------------------------------------------------
# Deployment plan
# --------------------------------------------------------------------------
echo -e "${GREEN}🚀 OpenMentor Production Deployment${NC}"
echo "=================================="
echo ""
echo "Registry: $REGISTRY"
echo "VM: $_VM_SSH_USER@$_VM_SSH_HOST ($REMOTE_INFRA_DIR)"
echo ""
echo "Deployment plan:"
if [ "$DEPLOY_FRONTEND" = true ]; then
    echo -e "  • frontend: BUILD + PUSH + DEPLOY (${BLUE}$FRONTEND_GIT_TAG${NC})"
else
    echo -e "  • frontend: ${YELLOW}keep current tag${NC}"
fi
if [ "$DEPLOY_BACKEND" = true ]; then
    echo -e "  • backend:  BUILD + PUSH + DEPLOY (${BLUE}$BACKEND_GIT_TAG${NC}) — backend + worker + migrate"
else
    echo -e "  • backend:  ${YELLOW}keep current tag${NC}"
fi
if [ "$DEPLOY_INFRA" = true ]; then
    echo -e "  • infra:    SYNC infra/ + converge compose (up -d --remove-orphans)"
    echo "              restart/rebuild services whose bind-mounted config changed"
else
    echo -e "  • infra:    ${YELLOW}skip (no config sync)${NC}"
fi
echo ""
echo "Every deploy also re-uploads .env.production as the VM's .env"
echo "(services not being deployed keep their current image tags)."
echo ""

if [ "$DRY_RUN" = true ]; then
    echo -e "${YELLOW}--dry-run: stopping here, nothing was executed.${NC}"
    exit 0
fi

# Confirmation prompt
if [ "$SKIP_CONFIRM" = false ]; then
    read -p "$(echo -e ${YELLOW}Do you want to proceed with deployment? \(yes/no\):${NC} )" -r
    echo
    if [[ ! $REPLY =~ ^[Yy][Ee][Ss]$ ]]; then
        echo -e "${YELLOW}Deployment cancelled${NC}"
        exit 0
    fi
fi

# --------------------------------------------------------------------------
# Step 1/9: Registry login
# --------------------------------------------------------------------------
if [ "$DEPLOY_FRONTEND" = true ] || [ "$DEPLOY_BACKEND" = true ]; then
    echo -e "${BLUE}🔑 Step 1/9: Logging in to AWS ECR...${NC}"

    # Preflight: the LOCAL push login uses YOUR aws CLI identity (which must
    # have ECR push access) — the VM itself holds no AWS credentials —
    # those are only used on the VM for pulls.
    if ! command -v aws >/dev/null 2>&1; then
        echo -e "${RED}❌ aws CLI not found${NC}"
        echo -e "${YELLOW}💡 Install it (e.g. brew install awscli) and configure an identity with ECR push access${NC}"
        exit 1
    fi
    if ! aws sts get-caller-identity >/dev/null 2>&1; then
        echo -e "${RED}❌ No usable AWS identity (aws sts get-caller-identity failed)${NC}"
        echo -e "${YELLOW}💡 Configure credentials (aws configure / aws sso login / AWS_PROFILE) with ECR push access${NC}"
        exit 1
    fi

    if ! aws ecr get-login-password --region "$AWS_REGION" | docker login \
        --username AWS \
        --password-stdin \
        "$ECR_REGISTRY"; then
        echo -e "${RED}❌ Failed to login to container registry${NC}"
        exit 1
    fi
    echo -e "${GREEN}✅ Logged in successfully${NC}"
else
    echo -e "${YELLOW}⏭️  Step 1/9: No images to push — skipping registry login${NC}"
fi
echo ""

# --------------------------------------------------------------------------
# Step 2/9: Build frontend image
# --------------------------------------------------------------------------
if [ "$DEPLOY_FRONTEND" = true ]; then
    echo -e "${BLUE}🏗️  Step 2/9: Building frontend image...${NC}"
    cd "$FRONTEND_DIR"

    # Load production build args
    NEXT_PUBLIC_GO_API_URL="${NEXT_PUBLIC_GO_API_URL:-http://backend:8081}"
    NEXT_PUBLIC_TURNSTILE_SITE_KEY="${NEXT_PUBLIC_TURNSTILE_SITE_KEY}"
    NEXT_PUBLIC_S3_STORAGE_ENDPOINT="${NEXT_PUBLIC_S3_STORAGE_ENDPOINT:-s3.eu-central-1.amazonaws.com}"
    NEXT_PUBLIC_S3_STORAGE_BUCKET="${NEXT_PUBLIC_S3_STORAGE_BUCKET:-mentor-images}"
    NEXT_PUBLIC_CDN_ENDPOINT="${NEXT_PUBLIC_CDN_ENDPOINT:-cdn.openmentor.io}"
    NEXT_PUBLIC_O11Y_SERVICE_NAMESPACE="${NEXT_PUBLIC_O11Y_SERVICE_NAMESPACE:-openmentor-frontend}"
    NEXT_PUBLIC_O11Y_FE_SERVICE_VERSION="${NEXT_PUBLIC_O11Y_FE_SERVICE_VERSION:-1.0.0}"
    NEXT_PUBLIC_FARO_APP_NAME="${NEXT_PUBLIC_FARO_APP_NAME:-openmentor-frontend}"
    NEXT_PUBLIC_FARO_COLLECTOR_URL="${NEXT_PUBLIC_FARO_COLLECTOR_URL}"
    NEXT_PUBLIC_FARO_SAMPLE_RATE="${NEXT_PUBLIC_FARO_SAMPLE_RATE:-0.5}"
    FARO_API_ENDPOINT="${FARO_API_ENDPOINT}"
    FARO_APP_ID="${FARO_APP_ID}"
    FARO_STACK_ID="${FARO_STACK_ID}"
    FARO_API_KEY="${FARO_API_KEY}"
    NEXT_PUBLIC_APP_ENV="${NEXT_PUBLIC_APP_ENV:-production}"
    NEXT_PUBLIC_ANALYTICS_PROVIDER="${NEXT_PUBLIC_ANALYTICS_PROVIDER:-posthog}"
    NEXT_PUBLIC_ANALYTICS_EVENT_VERSION="${NEXT_PUBLIC_ANALYTICS_EVENT_VERSION:-v1}"
    NEXT_PUBLIC_POSTHOG_KEY="${NEXT_PUBLIC_POSTHOG_KEY}"
    NEXT_PUBLIC_POSTHOG_HOST="${NEXT_PUBLIC_POSTHOG_HOST}"
    POSTHOG_PERSONAL_API_KEY="${POSTHOG_PERSONAL_API_KEY}"
    POSTHOG_PROJECT_ID="${POSTHOG_PROJECT_ID}"

    # The two build-time CREDENTIALS go in as BuildKit secrets, not build args
    # (C12): a build arg is recorded in the declaring stage's metadata and is
    # readable by every later instruction in it, while a secret mount exists only
    # for the one RUN that reads it. Files rather than env, because `--secret`
    # takes a source path or an env NAME and files keep this working when either
    # value is unset.
    BUILD_SECRETS_DIR="$(mktemp -d)"
    # This trap only needs to cover until the build finishes: step 7 re-arms
    # EXIT for its own temp files (bash keeps ONE trap per signal), so the dir
    # is also removed eagerly right after the build below.
    # shellcheck disable=SC2064 # expand BUILD_SECRETS_DIR now, while it is set
    trap "rm -rf '$BUILD_SECRETS_DIR'" EXIT
    (umask 077; printf '%s' "$POSTHOG_PERSONAL_API_KEY" > "$BUILD_SECRETS_DIR/posthog_personal_api_key")
    (umask 077; printf '%s' "$FARO_API_KEY" > "$BUILD_SECRETS_DIR/faro_api_key")

    # BuildKit is required for --secret. It is the default since Docker 23; set
    # explicitly so an older daemon fails on the unknown flag instead of quietly
    # building a frontend with no PostHog or Faro configuration.
    DOCKER_BUILDKIT=1 docker build \
        --platform linux/amd64 \
        --secret "id=posthog_personal_api_key,src=$BUILD_SECRETS_DIR/posthog_personal_api_key" \
        --secret "id=faro_api_key,src=$BUILD_SECRETS_DIR/faro_api_key" \
        --build-arg NEXT_PUBLIC_GO_API_URL="$NEXT_PUBLIC_GO_API_URL" \
        --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY="$NEXT_PUBLIC_TURNSTILE_SITE_KEY" \
        --build-arg NEXT_PUBLIC_S3_STORAGE_ENDPOINT="$NEXT_PUBLIC_S3_STORAGE_ENDPOINT" \
        --build-arg NEXT_PUBLIC_S3_STORAGE_BUCKET="$NEXT_PUBLIC_S3_STORAGE_BUCKET" \
        --build-arg NEXT_PUBLIC_CDN_ENDPOINT="$NEXT_PUBLIC_CDN_ENDPOINT" \
        --build-arg NEXT_PUBLIC_O11Y_SERVICE_NAMESPACE="$NEXT_PUBLIC_O11Y_SERVICE_NAMESPACE" \
        --build-arg NEXT_PUBLIC_O11Y_FE_SERVICE_VERSION="$NEXT_PUBLIC_O11Y_FE_SERVICE_VERSION" \
        --build-arg NEXT_PUBLIC_FARO_APP_NAME="$NEXT_PUBLIC_FARO_APP_NAME" \
        --build-arg NEXT_PUBLIC_FARO_COLLECTOR_URL="$NEXT_PUBLIC_FARO_COLLECTOR_URL" \
        --build-arg NEXT_PUBLIC_FARO_SAMPLE_RATE="$NEXT_PUBLIC_FARO_SAMPLE_RATE" \
        --build-arg NEXT_PUBLIC_POSTHOG_KEY="$NEXT_PUBLIC_POSTHOG_KEY" \
        --build-arg NEXT_PUBLIC_POSTHOG_HOST="$NEXT_PUBLIC_POSTHOG_HOST" \
        --build-arg POSTHOG_PROJECT_ID="$POSTHOG_PROJECT_ID" \
        --build-arg FARO_API_ENDPOINT="$FARO_API_ENDPOINT" \
        --build-arg FARO_APP_ID="$FARO_APP_ID" \
        --build-arg FARO_STACK_ID="$FARO_STACK_ID" \
        --build-arg NEXT_PUBLIC_APP_ENV="$NEXT_PUBLIC_APP_ENV" \
        --build-arg NEXT_PUBLIC_ANALYTICS_PROVIDER="$NEXT_PUBLIC_ANALYTICS_PROVIDER" \
        --build-arg NEXT_PUBLIC_ANALYTICS_EVENT_VERSION="$NEXT_PUBLIC_ANALYTICS_EVENT_VERSION" \
        -t "$FRONTEND_IMAGE:$FRONTEND_GIT_TAG" \
        .

    if [ $? -ne 0 ]; then
        echo -e "${RED}❌ Failed to build frontend image${NC}"
        exit 1
    fi
    # Remove the plaintext credentials now: step 7's trap replaces this one,
    # so waiting for EXIT would leave them in /tmp after a successful deploy.
    rm -rf "$BUILD_SECRETS_DIR"
    echo -e "${GREEN}✅ Frontend image built${NC}"
else
    echo -e "${YELLOW}⏭️  Step 2/9: Skipping frontend build${NC}"
fi
echo ""

# --------------------------------------------------------------------------
# Step 3/9: Build backend image
# --------------------------------------------------------------------------
if [ "$DEPLOY_BACKEND" = true ]; then
    echo -e "${BLUE}🏗️  Step 3/9: Building backend image...${NC}"
    cd "$BACKEND_DIR"

    docker build \
        --platform linux/amd64 \
        -t "$BACKEND_IMAGE:$BACKEND_GIT_TAG" \
        .

    if [ $? -ne 0 ]; then
        echo -e "${RED}❌ Failed to build backend image${NC}"
        exit 1
    fi
    echo -e "${GREEN}✅ Backend image built${NC}"
else
    echo -e "${YELLOW}⏭️  Step 3/9: Skipping backend build${NC}"
fi
echo ""

# --------------------------------------------------------------------------
# Step 4/9: Fetch current image tags from the VM (for services not deployed)
# --------------------------------------------------------------------------
if [ "$DEPLOY_FRONTEND" = false ] || [ "$DEPLOY_BACKEND" = false ]; then
    echo -e "${BLUE}📡 Step 4/9: Fetching current image tags from production...${NC}"
    REMOTE_ENV=$(ssh "${SSH_OPTS[@]}" \
        "$_VM_SSH_USER@$_VM_SSH_HOST" \
        "cat $REMOTE_INFRA_DIR/.env 2>/dev/null || echo ''")

    if [ -n "$REMOTE_ENV" ]; then
        CURRENT_FRONTEND_TAG=$(echo "$REMOTE_ENV" | grep "^FRONTEND_IMAGE_TAG=" | cut -d'=' -f2)
        CURRENT_BACKEND_TAG=$(echo "$REMOTE_ENV" | grep "^BACKEND_IMAGE_TAG=" | cut -d'=' -f2)
        # Fallback to IMAGE_TAG if separate tags don't exist (backward compatibility)
        if [ -z "$CURRENT_FRONTEND_TAG" ] || [ -z "$CURRENT_BACKEND_TAG" ]; then
            CURRENT_IMAGE_TAG=$(echo "$REMOTE_ENV" | grep "^IMAGE_TAG=" | cut -d'=' -f2)
            CURRENT_FRONTEND_TAG="${CURRENT_FRONTEND_TAG:-$CURRENT_IMAGE_TAG}"
            CURRENT_BACKEND_TAG="${CURRENT_BACKEND_TAG:-$CURRENT_IMAGE_TAG}"
        fi
    fi

    if [ -z "$CURRENT_FRONTEND_TAG" ] || [ -z "$CURRENT_BACKEND_TAG" ]; then
        echo -e "${RED}❌ Failed to fetch current tags from production${NC}"
        echo "Cannot skip builds without knowing current deployed versions"
        exit 1
    fi

    echo -e "${GREEN}✅ Current production tags:${NC}"
    echo "  • Frontend: $CURRENT_FRONTEND_TAG"
    echo "  • Backend: $CURRENT_BACKEND_TAG"
else
    echo -e "${YELLOW}⏭️  Step 4/9: All images rebuilt — current production tags not needed${NC}"
fi
echo ""

FRONTEND_IMAGE_TAG="${FRONTEND_GIT_TAG:-$CURRENT_FRONTEND_TAG}"
BACKEND_IMAGE_TAG="${BACKEND_GIT_TAG:-$CURRENT_BACKEND_TAG}"

# --------------------------------------------------------------------------
# Step 5/9: Push images
# --------------------------------------------------------------------------
if [ "$DEPLOY_FRONTEND" = true ] || [ "$DEPLOY_BACKEND" = true ]; then
    echo -e "${BLUE}📤 Step 5/9: Pushing images to registry...${NC}"

    if [ "$DEPLOY_FRONTEND" = true ]; then
        echo "Pushing frontend ($FRONTEND_GIT_TAG)..."
        docker push "$FRONTEND_IMAGE:$FRONTEND_GIT_TAG"
        if [ $? -ne 0 ]; then
            echo -e "${RED}❌ Failed to push frontend image${NC}"
            exit 1
        fi
    else
        echo -e "${YELLOW}Skipping frontend push (keeping current: $CURRENT_FRONTEND_TAG)${NC}"
    fi

    if [ "$DEPLOY_BACKEND" = true ]; then
        echo "Pushing backend ($BACKEND_GIT_TAG)..."
        docker push "$BACKEND_IMAGE:$BACKEND_GIT_TAG"
        if [ $? -ne 0 ]; then
            echo -e "${RED}❌ Failed to push backend image${NC}"
            exit 1
        fi
    else
        echo -e "${YELLOW}Skipping backend push (keeping current: $CURRENT_BACKEND_TAG)${NC}"
    fi

    echo -e "${GREEN}✅ Images pushed successfully${NC}"
else
    echo -e "${YELLOW}⏭️  Step 5/9: No images to push${NC}"
fi
echo ""

# --------------------------------------------------------------------------
# Step 6/9: Sync infra/ to the VM (infra target only)
# --------------------------------------------------------------------------
# rsync mirrors the deploy workflow: no --delete (runtime state living next
# to the compose files must survive), .env*/logs/alloy-secrets excluded.
# --checksum --itemize-changes tells us WHICH files actually changed so we
# can restart/rebuild only the services whose bind-mounted config changed
# (see "Bind-mount trap" in the header).
RESTART_ALLOY=0
REBUILD_BACKUP_SIDECAR=0
UP_FLAGS=""

if [ "$DEPLOY_INFRA" = true ]; then
    echo -e "${BLUE}📁 Step 6/9: Syncing infra/ to the VM...${NC}"
    cd "$SCRIPT_DIR"

    RSYNC_OUTPUT=$(rsync -az --checksum --itemize-changes \
        --exclude '.env' \
        --exclude '.env.*' \
        --exclude 'logs/' \
        --exclude 'alloy-secrets/' \
        -e "ssh ${_VM_SSH_KEY_FILE:+-i $_VM_SSH_KEY_FILE }-o StrictHostKeyChecking=accept-new" \
        "$SCRIPT_DIR/" \
        "$_VM_SSH_USER@$_VM_SSH_HOST:$REMOTE_INFRA_DIR/")

    if [ $? -ne 0 ]; then
        echo -e "${RED}❌ Failed to sync infra/ to the VM${NC}"
        exit 1
    fi

    # Files whose content changed on the VM (new or updated regular files)
    CHANGED_FILES=$(echo "$RSYNC_OUTPUT" | awk '$1 ~ /^[<>]f/ {print $2}')

    if [ -n "$CHANGED_FILES" ]; then
        echo "Changed files:"
        echo "$CHANGED_FILES" | sed 's/^/  • /'
    else
        echo "No file changes — compose convergence only."
    fi

    if echo "$CHANGED_FILES" | grep -qx 'alloy/config.alloy'; then
        RESTART_ALLOY=1
        echo -e "${YELLOW}  ↻ alloy/config.alloy changed → alloy will be restarted (bind-mounted config)${NC}"
    fi
    if echo "$CHANGED_FILES" | grep -q '^postgres-backup/'; then
        REBUILD_BACKUP_SIDECAR=1
        echo -e "${YELLOW}  ↻ postgres-backup/ changed → sidecar image will be rebuilt on the VM${NC}"
    fi

    UP_FLAGS="--remove-orphans"
    echo -e "${GREEN}✅ infra/ synced${NC}"
else
    echo -e "${YELLOW}⏭️  Step 6/9: Skipping infra sync${NC}"
fi
echo ""

# --------------------------------------------------------------------------
# Step 7/9: Upload runtime environment variables
# --------------------------------------------------------------------------
echo -e "${BLUE}🔐 Step 7/9: Uploading runtime environment variables...${NC}"

# Create temporary env file with image tags
TEMP_ENV_FILE=$(mktemp)
# Both hold a copy of .env.production, so clean up even on an early exit.
# shellcheck disable=SC2064 # expand TEMP_ENV_FILE now: it is set on the line
# above and must not depend on the variable still existing when the trap fires.
trap "rm -f $TEMP_ENV_FILE $TEMP_ENV_FILE.staging" EXIT

# Copy .env.production and set image tags (untouched services keep their
# currently deployed tags fetched in step 4)
printf '%s\n' "$ENV_PRODUCTION" > "$TEMP_ENV_FILE"
echo "" >> "$TEMP_ENV_FILE"
echo "# Auto-generated by deployment script" >> "$TEMP_ENV_FILE"
echo "FRONTEND_IMAGE_TAG=$FRONTEND_IMAGE_TAG" >> "$TEMP_ENV_FILE"
echo "BACKEND_IMAGE_TAG=$BACKEND_IMAGE_TAG" >> "$TEMP_ENV_FILE"
# Derived from the deploy target, appended last so it wins over the template:
# --staging uploads this same .env.production to a different VM, so this is the
# only thing that keeps the two apart in the shared Grafana Cloud tenant (the
# per-deployment backup-freshness alert depends on it).
echo "DEPLOYMENT_NAME=$_DEPLOYMENT_NAME" >> "$TEMP_ENV_FILE"

if [ "$STAGING" = true ]; then
    # Compose interpolates DOMAIN into Traefik's router rule and ACME cert, so
    # a staging VM must be told its own hostname or it serves production's
    # (and step 9/9 could never pass).
    sed '/^DOMAIN=/d' "$TEMP_ENV_FILE" > "$TEMP_ENV_FILE.staging"
    echo "DOMAIN=$_DOMAIN" >> "$TEMP_ENV_FILE.staging"
    mv "$TEMP_ENV_FILE.staging" "$TEMP_ENV_FILE"
fi

# H9: upload to a side file and swap it in under the deploy lock, instead of
# scp-ing straight over the live .env. Two reasons. A scp that dies halfway used
# to leave production with a TRUNCATED .env; a rename is atomic. And this is one
# of the three writers of that file (with the deploy workflow and rollback.sh) —
# taking the same lock deploy-remote.sh takes keeps the swap out of the middle of
# somebody else's converge. The rollback target itself is .env.lastgood, which
# only a health-verified deploy writes; see the header of deploy-remote.sh.
echo "Uploading .env file to production VM..."
if ! scp "${SSH_OPTS[@]}" \
    "$TEMP_ENV_FILE" \
    "$_VM_SSH_USER@$_VM_SSH_HOST:$REMOTE_INFRA_DIR/.env.incoming"; then
    echo -e "${RED}❌ Failed to upload environment file${NC}"
    exit 1
fi

if ! ssh "${SSH_OPTS[@]}" \
    "$_VM_SSH_USER@$_VM_SSH_HOST" \
    "bash -s -- $(printf '%q' "$REMOTE_INFRA_DIR")" <<'ENV_SWAP'
set -e
cd "$1"

if ! command -v flock >/dev/null 2>&1; then
    echo "flock (util-linux) is not installed on this VM - refusing to deploy unserialized."
    exit 1
fi
exec 9>>.deploy.lock
chmod 600 .deploy.lock 2>/dev/null || true
if ! flock -w "${DEPLOY_LOCK_WAIT:-900}" 9; then
    echo "Timed out waiting for the deploy lock: another deploy or rollback is converging this VM. Nothing was changed."
    exit 1
fi

# Snapshot before the swap; timestamped so a concurrent writer cannot destroy
# it, pruned to the 5 newest because each one is a copy of every secret.
if [ -f .env ]; then
    snapshot=".env.backup.$(date +%s)"
    cp .env "$snapshot"
    chmod 600 "$snapshot"
    # shellcheck disable=SC2012 # fixed prefix, no user-supplied names
    ls -1t .env.backup.* 2>/dev/null | tail -n +6 | xargs -r rm -f
    echo "Snapshotted the current .env as $snapshot"
fi

chmod 600 .env.incoming
mv .env.incoming .env
ENV_SWAP
then
    echo -e "${RED}❌ Failed to install the uploaded environment file${NC}"
    exit 1
fi

echo -e "${GREEN}✅ Environment variables uploaded securely${NC}"
echo ""

# Step 7b: Create Alloy database observability secrets on the VM
# The DSN is extracted from the already-uploaded .env file on the remote machine
# so that the password never appears as a command-line argument.
POSTGRES_OBS_DSN_LOCAL=$(printf '%s\n' "$ENV_PRODUCTION" | grep "^POSTGRES_OBS_DSN=" | cut -d'=' -f2-)
if [ -n "$POSTGRES_OBS_DSN_LOCAL" ]; then
    echo -e "${BLUE}🔐 Step 7b: Creating Alloy database observability secrets...${NC}"

    SECRETS_SCRIPT=$(cat <<'SECRETS_SCRIPT_EOF'
#!/bin/bash
set -e
SECRETS_DIR=/opt/openmentor/infra/alloy-secrets

mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"

# Extract DSN from the uploaded .env and write it to the secrets file
grep "^POSTGRES_OBS_DSN=" /opt/openmentor/infra/.env | cut -d'=' -f2- | tr -d '\n' \
    > "$SECRETS_DIR/postgres_secret_openmentor"
chmod 600 "$SECRETS_DIR/postgres_secret_openmentor"

echo "Database observability secrets ready in $SECRETS_DIR"
SECRETS_SCRIPT_EOF
)

    ssh "${SSH_OPTS[@]}" \
        "$_VM_SSH_USER@$_VM_SSH_HOST" \
        "bash -s" <<< "$SECRETS_SCRIPT"

    if [ $? -ne 0 ]; then
        echo -e "${YELLOW}⚠️  Failed to create Alloy database secrets (non-fatal, observability only)${NC}"
    else
        echo -e "${GREEN}✅ Alloy database observability secrets created${NC}"
    fi
    echo ""
else
    echo -e "${YELLOW}⚠️  POSTGRES_OBS_DSN not set in .env.production – skipping Alloy database secrets${NC}"
    echo ""
fi

# --------------------------------------------------------------------------
# Step 8/9: Deploy on the VM (pull, converge, health checks, auto-rollback)
# --------------------------------------------------------------------------
echo -e "${BLUE}🚢 Step 8/9: Deploying to production VM...${NC}"
cd "$SCRIPT_DIR"

# The remote deploy logic lives in deploy-remote.sh — the single canonical
# script shared with .github/workflows/deploy.yml. The LOCAL checked-out
# copy is piped over ssh stdin (never the rsynced copy on the VM, which
# app-only deploys don't refresh). Compose convergence recreates ONLY the
# services whose image tag (or definition) changed; everything else keeps
# running untouched.

# Log the VM's docker into ECR from HERE: the token is minted with the
# operator's local aws identity and piped over ssh stdin — it never
# appears in arguments, env files, or on the VM's disk, and the VM needs
# neither the aws CLI nor AWS credentials (Ubuntu 24.04 dropped the
# awscli package anyway).
echo -e "${BLUE}🔑 Logging the VM into ECR (token minted locally)...${NC}"
if ! command -v aws >/dev/null; then
    echo -e "${RED}❌ aws CLI not found locally — needed to mint the ECR token${NC}"
    echo "   brew install awscli && aws configure (an identity with ECR access)"
    exit 1
fi
if ! aws ecr get-login-password --region "$AWS_REGION" | \
    ssh "${SSH_OPTS[@]}" "$_VM_SSH_USER@$_VM_SSH_HOST" \
    "docker login --username AWS --password-stdin '$ECR_REGISTRY'"; then
    echo -e "${RED}❌ ECR login on the VM failed${NC}"
    exit 1
fi

# Execute deployment on remote VM (local deploy-remote.sh piped over stdin)
DEPLOY_EXIT_CODE=0
# printf %q: ssh flattens argv into one unquoted string, which silently
# DROPS empty arguments (an empty UP_FLAGS made the remote script read the
# alloy flag as a compose service name). %q preserves every arg, empty ones
# included, across the ssh boundary.
#
# H9: the last two arguments are the tags step 7 just swapped in. The lock was
# released when that ssh session exited, so deploy-remote.sh re-checks .env
# against them under its own lock before pulling — a concurrent writer that
# reverted the swap fails this deploy loudly instead of getting its own tags
# deployed under this run's banner.
ssh "${SSH_OPTS[@]}" \
    "$_VM_SSH_USER@$_VM_SSH_HOST" \
    "bash -s -- $(printf '%q ' "$UP_FLAGS" "$RESTART_ALLOY" "$REBUILD_BACKUP_SIDECAR" "$FRONTEND_IMAGE_TAG" "$BACKEND_IMAGE_TAG")" \
    < "$SCRIPT_DIR/deploy-remote.sh" \
    || DEPLOY_EXIT_CODE=$?

# Exit 2 is deploy-remote.sh's "converged and every app health check passed, but
# the postgres-backup sidecar is UNHEALTHY" (stale dumps). The deploy did NOT
# fail and must not be reported as failed; the run still ends non-zero, held to
# the very end so the summary and the public-endpoint check below still run.
BACKUP_UNHEALTHY_AFTER_DEPLOY=false
if [ $DEPLOY_EXIT_CODE -eq 2 ]; then
    BACKUP_UNHEALTHY_AFTER_DEPLOY=true
    DEPLOY_EXIT_CODE=0
fi

if [ $DEPLOY_EXIT_CODE -ne 0 ]; then
    echo -e "${RED}❌ Deployment failed!${NC}"
    echo -e "${YELLOW}💡 Check the logs above for details${NC}"
    exit 1
fi

echo -e "${GREEN}✅ Deployment successful${NC}"
echo ""

# --------------------------------------------------------------------------
# Step 9/9: Verify public endpoint
#
# Mandatory and fatal: deploy-remote.sh only probes container loopback, so a
# broken cert, router or middleware still looks healthy to it.
# --------------------------------------------------------------------------
echo -e "${BLUE}🔍 Step 9/9: Verifying public endpoint...${NC}"

URL="https://$_DOMAIN/api/healthcheck"
# ~2 min budget: the frontend container has a 40s start_period, and Traefik
# needs a moment to pick up the recreated container (longer while a
# certificate is being issued or renewed).
ATTEMPTS=12
DELAY=10
HTTP_STATUS=000
CURL_EXIT=0

for attempt in $(seq 1 "$ATTEMPTS"); do
    CURL_EXIT=0
    # -sS keeps curl's own diagnosis (bad certificate, DNS failure) on stderr;
    # %{http_code} is 000 when the request never completed.
    HTTP_STATUS=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$URL") || CURL_EXIT=$?
    if [ "$HTTP_STATUS" = "200" ]; then
        break
    fi
    echo -e "${YELLOW}   attempt $attempt/$ATTEMPTS: HTTP $HTTP_STATUS (curl exit $CURL_EXIT)${NC}"
    if [ "$attempt" -lt "$ATTEMPTS" ]; then sleep "$DELAY"; fi
done

if [ "$HTTP_STATUS" != "200" ]; then
    echo -e "${RED}❌ $URL never returned HTTP 200 (last: HTTP $HTTP_STATUS, curl exit $CURL_EXIT)${NC}"
    echo -e "${YELLOW}💡 The containers passed their loopback health checks, so suspect DNS,${NC}"
    echo -e "${YELLOW}   the Let's Encrypt certificate, or Traefik routing/middleware:${NC}"
    echo -e "${YELLOW}     ssh $_VM_SSH_USER@$_VM_SSH_HOST 'docker logs traefik --tail 100'${NC}"
    echo -e "${YELLOW}   The site is very likely down — roll back:${NC}"
    echo -e "${YELLOW}     ./rollback.sh <previous-sha>${NC}"
    exit 1
fi

echo -e "${GREEN}✅ Public health check passed (HTTP 200 through Traefik)${NC}"

echo ""
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo -e "${GREEN}✨ Deployment completed successfully! ✨${NC}"
echo -e "${GREEN}════════════════════════════════════════${NC}"
echo ""
echo "📋 Deployment Summary:"
echo "  • Frontend: $FRONTEND_IMAGE:$FRONTEND_IMAGE_TAG"
echo "  • Backend: $BACKEND_IMAGE:$BACKEND_IMAGE_TAG"
if [ "$DEPLOY_INFRA" = true ]; then
    echo "  • Infra: synced (alloy restart: $RESTART_ALLOY, backup sidecar rebuild: $REBUILD_BACKUP_SIDECAR)"
fi
echo "  • URL: https://$_DOMAIN (verified: HTTP 200 through Traefik)"
echo ""
echo "🔗 Next steps:"
echo "  1. Monitor application at https://$_DOMAIN"
echo "  2. Check Grafana dashboards for metrics"
echo "  3. Verify logs in Grafana Loki"
echo ""

# Non-zero last, so nothing reports this run green while the nightly dump is
# stale. The deploy above stands; only the backups need attention.
if [ "$BACKUP_UNHEALTHY_AFTER_DEPLOY" = true ]; then
    echo -e "${RED}❌ postgres-backup reports UNHEALTHY: the newest successful pg_dump is${NC}"
    echo -e "${RED}   past BACKUP_MAX_AGE_HOURS (or none has ever succeeded on this volume),${NC}"
    echo -e "${RED}   so the documented 24h RPO is not being met. The deploy above is fine${NC}"
    echo -e "${RED}   and nothing was rolled back. See the sidecar output further up and${NC}"
    echo -e "${RED}   ../docs/runbooks/postgres-backup-restore.md${NC}"
    echo ""
    exit 2
fi
