-- Runs once, on the first container start with an empty volume.

-- pg_trgm powers fuzzy matching of spoken item and party names (Phase 2).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Separate database for integration tests, so tests never touch dev data.
CREATE DATABASE boltabiz_test;
\connect boltabiz_test
CREATE EXTENSION IF NOT EXISTS pg_trgm;
