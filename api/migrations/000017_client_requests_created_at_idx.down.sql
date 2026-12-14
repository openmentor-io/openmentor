-- Reverses 000017. Lossless: the index holds no data, only the admin list's
-- sort gets slower.
DROP INDEX IF EXISTS client_requests_created_at_idx;
