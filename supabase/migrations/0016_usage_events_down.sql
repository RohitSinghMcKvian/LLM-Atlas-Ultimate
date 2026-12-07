-- Reverses 0016_usage_events.sql. Drops every recorded usage row.
drop function if exists usage_spend_since(uuid, timestamptz);
drop table if exists usage_events;
