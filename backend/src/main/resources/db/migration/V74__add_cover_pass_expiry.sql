-- Add expiry timestamp to cover passes
ALTER TABLE cover_passes ADD COLUMN expires_at TIMESTAMP WITH TIME ZONE;
