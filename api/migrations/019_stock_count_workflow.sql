SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.stock_counts
  ADD COLUMN blind_count boolean NOT NULL DEFAULT true,
  ADD COLUMN request_fingerprint text,
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN approved_by uuid REFERENCES stockroom.users(id),
  ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT stock_counts_submission_state_check
    CHECK ((count_status IN ('submitted','approved') AND submitted_at IS NOT NULL) OR count_status IN ('in_progress','cancelled')),
  ADD CONSTRAINT stock_counts_approval_state_check
    CHECK ((count_status='approved') = (approved_at IS NOT NULL AND approved_by IS NOT NULL));

ALTER TABLE stockroom.stock_count_lines
  ADD COLUMN counted_at timestamptz,
  ADD COLUMN counted_system_quantity numeric(18,3) CHECK (counted_system_quantity IS NULL OR counted_system_quantity >= 0),
  ADD COLUMN note text,
  ADD CONSTRAINT stock_count_lines_note_length CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500);

ALTER TABLE stockroom.stock_document_lines
  DROP CONSTRAINT stock_document_lines_quantity_check,
  ADD CONSTRAINT stock_document_lines_quantity_check CHECK (quantity >= 0);

CREATE FUNCTION stockroom.enforce_zero_quantity_for_counts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity=0 AND NOT EXISTS (
    SELECT 1 FROM stockroom.stock_documents d
     WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.document_id AND d.document_type='count_adjustment'
  ) THEN
    RAISE EXCEPTION 'zero quantity is only valid for stock count documents' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_document_lines_zero_count_only
  BEFORE INSERT OR UPDATE OF quantity ON stockroom.stock_document_lines
  FOR EACH ROW EXECUTE FUNCTION stockroom.enforce_zero_quantity_for_counts();

CREATE INDEX stock_counts_warehouse_status_idx
  ON stockroom.stock_documents(tenant_id,warehouse_id,created_at DESC,id)
  WHERE document_type='count_adjustment';
CREATE INDEX stock_count_lines_document_idx
  ON stockroom.stock_document_lines(tenant_id,document_id,line_number);
