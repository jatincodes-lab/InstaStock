ALTER TABLE stockroom.stock_documents
  ADD COLUMN reason text;

ALTER TABLE stockroom.stock_documents
  ADD CONSTRAINT stock_documents_adjustment_reason_check
  CHECK (document_type <> 'adjustment' OR reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500);
