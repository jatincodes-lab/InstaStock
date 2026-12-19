const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export const EMAIL_TEMPLATES = Object.freeze({
  workspaceWelcome: "stockspace-workspace-welcome",
  teamInvitation: "stockspace-team-invitation",
  passwordReset: "stockspace-password-reset",
  planActivated: "stockspace-plan-activated",
  paymentFailed: "stockspace-payment-failed",
  planChangeScheduled: "stockspace-plan-change-scheduled",
});

export function templateEmail({ to, id, variables }) {
  if (typeof to !== "string" || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to) || !Object.values(EMAIL_TEMPLATES).includes(id)) {
    throw new Error("Invalid transactional email recipient or template.");
  }
  if (!variables || typeof variables !== "object" || Array.isArray(variables) ||
      Object.entries(variables).some(([key, value]) => !/^[A-Z][A-Z0-9_]*$/.test(key) || typeof value !== "string" || /[\r\n\u0000]/.test(value))) {
    throw new Error("Invalid transactional email template variables.");
  }
  return { to, template: { id, variables } };
}

export function transactionalEmail({ to, subject, preheader, title, message, actionLabel, actionUrl, expiry, safety }) {
  const text = [title, message, `${actionLabel}: ${actionUrl}`, expiry, safety, "StockSpace · Keep every location in view."].filter(Boolean).join("\n\n");
  return {
    to, subject, text,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f3f6f2;font-family:Arial,Helvetica,sans-serif;color:#24332a"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6f2"><tr><td align="center" style="padding:36px 16px"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#fff;border:1px solid #e3e9e1;border-radius:14px;overflow:hidden"><tr><td style="padding:26px 32px;border-bottom:1px solid #e8ede6"><span style="font-size:13px;font-weight:700;letter-spacing:2px;color:#31543a">STOCKSPACE</span></td></tr><tr><td style="padding:38px 32px 32px"><p style="margin:0 0 10px;color:#6b8069;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase">${escapeHtml(preheader)}</p><h1 style="margin:0 0 16px;color:#25382a;font-size:26px;line-height:1.25;letter-spacing:-.5px">${escapeHtml(title)}</h1><p style="margin:0 0 26px;color:#526052;font-size:15px;line-height:1.65">${escapeHtml(message)}</p><table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#315b3a" style="border-radius:8px"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:13px 21px;color:#fff;font-size:14px;font-weight:700;text-decoration:none">${escapeHtml(actionLabel)}</a></td></tr></table><p style="margin:24px 0 7px;color:#737f73;font-size:12px;line-height:1.6">${escapeHtml(expiry)}</p><p style="margin:0;color:#737f73;font-size:12px;line-height:1.6">If the button doesn’t work, copy this link into your browser:</p><p style="margin:8px 0 0;font-size:12px;line-height:1.6;overflow-wrap:anywhere"><a href="${escapeHtml(actionUrl)}" style="color:#315b3a">${escapeHtml(actionUrl)}</a></p>${safety ? `<p style="margin:22px 0 0;padding-top:18px;border-top:1px solid #e8ede6;color:#737f73;font-size:12px;line-height:1.6">${escapeHtml(safety)}</p>` : ""}</td></tr><tr><td style="padding:20px 32px;background:#f8faf7;color:#748074;font-size:11px;line-height:1.6">StockSpace · Keep every location in view.<br>This is an automated message. Replies to this email are not monitored.</td></tr></table></td></tr></table></body></html>`,
  };
}
