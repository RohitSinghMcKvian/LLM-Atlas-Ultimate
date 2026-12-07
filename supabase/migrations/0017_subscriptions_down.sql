-- Reverses 0017_subscriptions.sql. Drops all subscription, grant and webhook rows.
drop table if exists webhook_events;
drop table if exists entitlement_grants;
drop table if exists subscriptions;
