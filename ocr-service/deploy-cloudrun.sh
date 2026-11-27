#!/usr/bin/env bash
# Build ocr-service with Cloud Build and deploy it to Cloud Run.
# Usage: PROJECT=my-project OCR_SERVICE_TOKEN=... ./deploy-cloudrun.sh
# Needs roles: Cloud Run Admin, Cloud Build Editor, Artifact Registry Administrator,
# Service Account User, Service Usage Admin. Billing must be enabled on the project.
set -euo pipefail
PROJECT="${PROJECT:?set PROJECT}"
REGION="${REGION:-asia-southeast2}"
SERVICE="${SERVICE:-food-split-ocr}"
REPO="${REPO:-food-split}"
: "${OCR_SERVICE_TOKEN:?set OCR_SERVICE_TOKEN (shared secret also given to the app)}"
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPO/$SERVICE:$(date +%Y%m%d-%H%M%S)"
cd "$(dirname "$0")"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com iam.googleapis.com --project "$PROJECT"
gcloud artifacts repositories describe "$REPO" --location "$REGION" --project "$PROJECT" >/dev/null 2>&1 \
  || gcloud artifacts repositories create "$REPO" --repository-format docker \
       --location "$REGION" --project "$PROJECT"
# Models are fetched inside the Dockerfile by fetch_models.py (pinned HF commits, sha256-checked).
gcloud builds submit --project "$PROJECT" --region "$REGION" --tag "$IMAGE" .
gcloud run deploy "$SERVICE" --project "$PROJECT" --region "$REGION" --image "$IMAGE" \
  --memory 1Gi --cpu 1 --concurrency 1 --min-instances 0 --max-instances 2 --timeout 120 \
  --allow-unauthenticated --port 8080 \
  --set-env-vars "OCR_SERVICE_TOKEN=$OCR_SERVICE_TOKEN,OCR_MAX_BYTES=10485760,OCR_RATE_PER_MIN=20"
gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
