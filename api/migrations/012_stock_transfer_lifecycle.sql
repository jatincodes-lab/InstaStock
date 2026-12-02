SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.stock_documents DROP CONSTRAINT stock_documents_status_check;
ALTER TABLE stockroom.stock_documents ADD CONSTRAINT stock_documents_status_check
  CHECK (status IN ('draft','posted','partially_shipped','in_transit','partially_received','received','cancelled'));

UPDATE stockroom.stock_transfer_lines SET shipped_quantity=0 WHERE shipped_quantity IS NULL;
UPDATE stockroom.stock_transfer_lines SET received_quantity=0 WHERE received_quantity IS NULL;
ALTER TABLE stockroom.stock_transfer_lines
  ALTER COLUMN shipped_quantity SET DEFAULT 0,
  ALTER COLUMN shipped_quantity SET NOT NULL,
  ALTER COLUMN received_quantity SET DEFAULT 0,
  ALTER COLUMN received_quantity SET NOT NULL,
  ADD COLUMN cancelled_quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK(cancelled_quantity>=0),
  ADD COLUMN lost_quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK(lost_quantity>=0);

ALTER TABLE stockroom.stock_movements DROP CONSTRAINT stock_movements_event_type_check;
ALTER TABLE stockroom.stock_movements ADD CONSTRAINT stock_movements_event_type_check
  CHECK(event_type IN('receipt','issue','transfer_ship','transfer_receive','transfer_discrepancy','adjustment','return','reversal'));

CREATE TABLE stockroom.stock_transfer_actions(
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  idempotency_key uuid NOT NULL,
  stock_document_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN('create','ship','receive','cancel','discrepancy')),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,stock_document_id) REFERENCES stockroom.stock_documents(tenant_id,id)
);
CREATE INDEX stock_transfer_actions_document_idx ON stockroom.stock_transfer_actions(tenant_id,stock_document_id,created_at);

ALTER TABLE stockroom.stock_transfer_lines ADD CONSTRAINT stock_transfer_received_within_shipped
  CHECK(received_quantity + lost_quantity <= shipped_quantity);

CREATE FUNCTION stockroom.enforce_transfer_line_quantities() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE requested numeric(18,3);
BEGIN
  SELECT quantity INTO requested FROM stockroom.stock_document_lines
   WHERE tenant_id=NEW.tenant_id AND id=NEW.stock_document_line_id FOR KEY SHARE;
  IF NOT FOUND OR NEW.shipped_quantity + NEW.cancelled_quantity > requested THEN
    RAISE EXCEPTION 'Transfer quantities exceed requested quantity' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_transfer_line_quantity_guard
  BEFORE INSERT OR UPDATE OF shipped_quantity,received_quantity,lost_quantity,cancelled_quantity
  ON stockroom.stock_transfer_lines FOR EACH ROW EXECUTE FUNCTION stockroom.enforce_transfer_line_quantities();

