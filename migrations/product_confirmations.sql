-- Product Confirmations to-do table for ShipGoods product confirmation replies
CREATE TABLE IF NOT EXISTS product_confirmations (
  id BIGSERIAL PRIMARY KEY,
  pid TEXT DEFAULT '',
  product_title TEXT NOT NULL,
  store TEXT NOT NULL DEFAULT 'Walsh & Farley',
  variant TEXT DEFAULT '',
  supplier_message TEXT NOT NULL,
  my_reply TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'replied', 'shipped')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for filtering by status
CREATE INDEX IF NOT EXISTS idx_product_confirmations_status ON product_confirmations(status);

-- Enable RLS (the API proxy uses service key, so this is for safety)
ALTER TABLE product_confirmations ENABLE ROW LEVEL SECURITY;

-- Allow all operations via service key (the /api/db proxy uses service role)
CREATE POLICY "Allow all via service key" ON product_confirmations
  FOR ALL USING (true) WITH CHECK (true);
