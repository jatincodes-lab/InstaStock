SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.sales_order_lines
  ADD COLUMN selected_batch_id uuid;

ALTER TABLE stockroom.sales_order_lines
  ADD CONSTRAINT sales_order_lines_selected_batch_fk
  FOREIGN KEY (tenant_id, selected_batch_id) REFERENCES stockroom.product_batches(tenant_id, id);

CREATE INDEX sales_order_lines_selected_batch_idx
  ON stockroom.sales_order_lines(tenant_id, selected_batch_id)
  WHERE selected_batch_id IS NOT NULL;
