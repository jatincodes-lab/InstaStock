import { pool } from "../src/db.mjs";
import { normalizeEmail } from "../src/security.mjs";

const email = normalizeEmail(process.env.PLATFORM_ADMIN_EMAIL);
if (!email) {
  console.error("Set PLATFORM_ADMIN_EMAIL to an existing active Stockroom account.");
  process.exitCode = 1;
} else {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('stockroom-platform-admin-bootstrap'))");
    const { rows: [user] } = await client.query("SELECT id FROM stockroom.users WHERE email_normalized=$1 AND status='active'", [email]);
    if (!user) throw new Error("No active account exists for PLATFORM_ADMIN_EMAIL");
    await client.query("INSERT INTO stockroom.platform_admins(user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET status='active'", [user.id]);
    await client.query("INSERT INTO stockroom.platform_admin_events(admin_user_id,action,entity_type,entity_id,details) VALUES ($1,'platform_admin.enabled','user',$1,'{}'::jsonb)", [user.id]);
    await client.query("COMMIT");
    console.log(`Enabled platform admin access for ${email}.`);
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Platform admin bootstrap failed:", error.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}
