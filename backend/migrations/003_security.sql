-- Run after 002_finish_backend.sql
-- Bumped when a password, role or active flag changes, so old sign-in tokens stop working at once
alter table users add column token_version int not null default 0;
-- Secret a paired tablet sends with its sales; pairing again replaces it
alter table tills add column device_key_hash text;
