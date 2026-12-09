-- phase: expand
-- (additive: one new index; an older image never reads it, so rollback may
-- cross it)
--
-- Backs the global admin requests list (D92), which pages over every request
-- ordered by created_at DESC, id DESC.
CREATE INDEX IF NOT EXISTS client_requests_created_at_idx ON client_requests (created_at DESC, id DESC);
