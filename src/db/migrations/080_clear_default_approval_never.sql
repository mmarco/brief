-- complete-uat-ws02-inbox-unread-attention (REV-02, design D7): name approval no longer writes Never by default.
-- Clear, once, the Never overrides an earlier build's approval wrote that way, and nothing else. A receipt's
-- saved_revision is a JavaScript digest, so this uses the conservative SQL equivalent: the override is cleared
-- only when
--   * the receipt is the latest one of the Contact that now holds its local profile (by the receipt's Contact or
--     by any local profile that Contact holds), it is not undone and it recorded no earlier explicit attention;
--   * that local profile still exists and its override is still Never;
--   * no local profile the Contact holds was edited after the receipt (every local profile writer bumps
--     updated_at, relationship and hidden included), so a later edit keeps the Never.
-- Nevers set through the Name in Brief editor, a Contact page or Attention rules have no receipt and stay. Names,
-- known-by-user state, receipts and updated_at are unchanged. A second run finds no Never to clear.
WITH holder AS (
  SELECT identity_value AS local_id, contact_id FROM contact_identity_holders WHERE identity_kind='local'
),
candidate AS (
  SELECT DISTINCT h.contact_id FROM contact_profiles p JOIN holder h ON h.local_id=p.local_id
  WHERE p.attention_override='never'
    AND EXISTS(SELECT 1 FROM contact_name_review_receipts r WHERE r.local_id=p.local_id)
),
latest AS (
  SELECT c.contact_id,
    (SELECT r.id FROM contact_name_review_receipts r
      WHERE r.contact_id=c.contact_id OR r.local_id IN (SELECT local_id FROM holder WHERE contact_id=c.contact_id)
      ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS receipt_id
  FROM candidate c
)
UPDATE contact_profiles SET attention_override=NULL
WHERE attention_override='never' AND local_id IN (
  SELECT r.local_id FROM latest l
  JOIN contact_name_review_receipts r ON r.id=l.receipt_id
  JOIN holder owner ON owner.local_id=r.local_id AND owner.contact_id=l.contact_id
  WHERE r.undone_at IS NULL AND r.prior_attention IS NULL
    AND NOT EXISTS(
      SELECT 1 FROM holder sibling JOIN contact_profiles edited ON edited.local_id=sibling.local_id
      WHERE sibling.contact_id=l.contact_id AND edited.updated_at>r.created_at)
);

INSERT INTO schema_migrations(version,applied_at) VALUES(80,unixepoch()*1000);
