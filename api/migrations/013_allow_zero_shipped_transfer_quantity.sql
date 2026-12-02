SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.stock_transfer_lines
  DROP CONSTRAINT stock_transfer_lines_shipped_quantity_check;

ALTER TABLE stockroom.stock_transfer_lines
  ADD CONSTRAINT stock_transfer_lines_shipped_quantity_check
  CHECK (shipped_quantity >= 0);
