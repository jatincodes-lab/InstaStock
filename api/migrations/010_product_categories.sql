SET LOCAL search_path TO stockroom, public;

CREATE TABLE stockroom.product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES stockroom.tenants(id),
  parent_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES stockroom.product_categories(tenant_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX product_categories_sibling_name_uq
  ON stockroom.product_categories (tenant_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)));
CREATE INDEX product_categories_parent_idx
  ON stockroom.product_categories (tenant_id, parent_id, status, lower(name));

ALTER TABLE stockroom.products ADD COLUMN category_id uuid;
ALTER TABLE stockroom.products
  ADD CONSTRAINT products_category_fk
  FOREIGN KEY (tenant_id, category_id) REFERENCES stockroom.product_categories(tenant_id, id);
CREATE INDEX products_category_idx ON stockroom.products (tenant_id, category_id) WHERE category_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM stockroom.products
     WHERE category IS NOT NULL
       AND (length(btrim(category)) > 200 OR category ~ '[[:cntrl:]]')
  ) THEN
    RAISE EXCEPTION 'Product category values need cleanup before migration 010 (over 200 characters or control characters).';
  END IF;
END $$;

INSERT INTO stockroom.product_categories (tenant_id, name)
SELECT DISTINCT ON (tenant_id, lower(btrim(category))) tenant_id, btrim(category)
  FROM stockroom.products
 WHERE category IS NOT NULL AND length(btrim(category)) > 0
 ORDER BY tenant_id, lower(btrim(category)), btrim(category);

UPDATE stockroom.products p
   SET category_id = c.id
  FROM stockroom.product_categories c
 WHERE c.tenant_id = p.tenant_id
   AND lower(btrim(c.name)) = lower(btrim(p.category))
   AND p.category IS NOT NULL;

CREATE FUNCTION stockroom.enforce_product_category_tree() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE parent_parent_id uuid;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT parent_id INTO parent_parent_id
      FROM stockroom.product_categories
     WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id
     FOR KEY SHARE;
    IF NOT FOUND OR parent_parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'Subcategories must belong directly to a top-level category.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.parent_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM stockroom.product_categories child
     WHERE child.tenant_id = NEW.tenant_id AND child.parent_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'A category with subcategories cannot become a subcategory.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER product_categories_tree_guard
  BEFORE INSERT OR UPDATE OF tenant_id, parent_id ON stockroom.product_categories
  FOR EACH ROW EXECUTE FUNCTION stockroom.enforce_product_category_tree();
