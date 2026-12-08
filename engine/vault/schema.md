# Vault schema (field names only — never real records here)

The vault lives in the CLIENT's account (database or Drive/Sheets). Agents reach it with the client's credentials. David has no access.

## leads
id, created_at, source (ad id / organic / referral), name, email, phone, sms_opt_in, email_opt_in, opt_in_timestamp, goal_free_text, stage (new|contacted|booked|showed|won|lost), owner_notes

## messages
id, lead_id, channel, agent, content, approved_by, sent_at

## outcomes
lead_id, booked_at, showed (bool), won (bool), value (optional)

## published
id, platform, format, url, script_id, approved_by, published_at, views, watch_time

## ops_logs
month, body (from engine/ops-log/TEMPLATE.md)
