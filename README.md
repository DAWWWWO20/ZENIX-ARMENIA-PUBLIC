# ZENIX NOVA

Public source distribution for ZENIX NOVA. This repository intentionally excludes local accounts, user data, runtime state, backups, credentials, and private test workspaces.

## Requirements

- Node.js compatible with the project dependencies
- npm
- Environment variables configured locally (see `.env.example`)

## Local setup

1. Copy `.env.example` to `.env`.
2. Add only the credentials and resource identifiers required for your environment.
3. Install dependencies with `npm ci`.
4. Start the application with `npm start`.

Never commit `.env`, access tokens, database connection strings, user data, or provider credentials.

## Environments

Use `ZENIX_ENVIRONMENT=local` for local development. Staging and production require separate databases, object-storage buckets, credentials, and deployment configuration. Do not reuse production credentials in staging.

## Scope of this public copy

Automated release preparation excludes test suites and operational tools until they receive a separate public-release review. It does not copy the original `.git` directory or any previous Git history.
