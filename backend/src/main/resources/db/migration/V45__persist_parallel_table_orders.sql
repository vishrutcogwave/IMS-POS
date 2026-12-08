ALTER TABLE orders
    ADD COLUMN parallel_table_order boolean NOT NULL DEFAULT false;
