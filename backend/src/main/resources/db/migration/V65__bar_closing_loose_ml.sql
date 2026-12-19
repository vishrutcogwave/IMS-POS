-- NULL for historical counts where only the combined volume was recorded.
ALTER TABLE bar_entries ADD COLUMN loose_ml bigint
  CHECK (loose_ml IS NULL OR (kind='CLOSE' AND counted_ml IS NOT NULL AND loose_ml BETWEEN 0 AND counted_ml));
