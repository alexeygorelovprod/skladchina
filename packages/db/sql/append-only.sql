CREATE OR REPLACE FUNCTION skladchina_reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %', TG_TABLE_NAME
    USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS ledger_entries_append_only ON ledger_entries;
CREATE TRIGGER ledger_entries_append_only
BEFORE UPDATE OR DELETE ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS ballots_append_only ON ballots;
CREATE TRIGGER ballots_append_only
BEFORE UPDATE OR DELETE ON ballots
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS vote_decisions_append_only ON vote_decisions;
CREATE TRIGGER vote_decisions_append_only
BEFORE UPDATE OR DELETE ON vote_decisions
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS audit_events_append_only ON audit_events;
CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS chat_messages_append_only ON chat_messages;
CREATE TRIGGER chat_messages_append_only
BEFORE UPDATE OR DELETE ON chat_messages
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS share_acceptances_append_only ON share_acceptances;
CREATE TRIGGER share_acceptances_append_only
BEFORE UPDATE OR DELETE ON share_acceptances
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS contribution_confirmations_append_only ON contribution_confirmations;
CREATE TRIGGER contribution_confirmations_append_only
BEFORE UPDATE OR DELETE ON contribution_confirmations
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS period_confirmations_append_only ON period_confirmations;
CREATE TRIGGER period_confirmations_append_only
BEFORE UPDATE OR DELETE ON period_confirmations
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();

DROP TRIGGER IF EXISTS email_outbox_append_only ON email_outbox;
CREATE TRIGGER email_outbox_append_only
BEFORE UPDATE OR DELETE ON email_outbox
FOR EACH ROW EXECUTE FUNCTION skladchina_reject_mutation();
