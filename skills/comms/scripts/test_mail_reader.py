"""Every mail provider against sample replies in the shape the real tools return."""

import base64
import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))
import comms
import mail_reader as mr

WEEK = (["example.com"], date(2026, 12, 7), date(2026, 12, 14))
b64 = lambda s, enc="utf-8": base64.urlsafe_b64encode(s.encode(enc)).decode().rstrip("=")


class Fake(unittest.TestCase):
    """Replaces the one function that starts a tool, and records what was asked."""

    def setUp(self):
        self.calls = []
        self.answers = lambda cmd: "{}"

        def run(cmd, timeout=0, ok=(0,)):
            self.calls.append(cmd)
            answer = self.answers(cmd)
            if isinstance(answer, Exception):
                raise answer
            return answer if isinstance(answer, str) else json.dumps(answer)
        self.enterContext(mock.patch.object(mr, "_run", run)) if hasattr(self, "enterContext") else self._patch(run)

    def _patch(self, run):  # Python 3.10
        p = mock.patch.object(mr, "_run", run)
        p.start()
        self.addCleanup(p.stop)

    def use(self, **tools):
        """Only the named providers are set up."""
        table = {n: ((lambda t=tools.get(n): t), *mr.PROVIDERS[n][1:]) for n in mr.NAMES}
        him = ((lambda: tools.get("himalaya")), *mr.HIMALAYA[1:])
        for name, value in (("PROVIDERS", table), ("HIMALAYA", him)):
            p = mock.patch.object(mr, name, value)
            p.start()
            self.addCleanup(p.stop)


def gmail_message(msg_id, sender="Ann <ann@example.com>", parts=None):
    return {
        "id": msg_id, "internalDate": "1765274400000",
        "payload": {
            "mimeType": "multipart/alternative", "body": {"size": 0},
            "headers": [{"name": "From", "value": sender}, {"name": "To", "value": "me@self.test"},
                        {"name": "Subject", "value": "Hello"}, {"name": "Message-ID", "value": f"<{msg_id}@x>"}],
            "parts": parts or [{"mimeType": "text/plain", "body": {"data": b64("plain café")}},
                               {"mimeType": "text/html", "body": {"data": b64("<p>html</p>")}}],
        },
    }


class Gmail(Fake):
    def params(self, i):
        return json.loads(self.calls[i][-1])

    def test_inbox_reads_the_text_inside_parts(self):
        self.answers = lambda c: {"messages": [{"id": "a"}]} if "list" in c else gmail_message("a")
        m, = mr.gmail_recent(["gws"], 5, False)
        self.assertEqual((m["body"], m["subject"], m["date_iso"], m["message_id"]), ("plain café", "Hello", "2025-12-09T10:00:00Z", "a@x"))
        self.assertEqual(self.params(0)["q"], "in:inbox")

    def test_no_mail_has_no_messages_field(self):
        self.answers = lambda c: {"resultSizeEstimate": 0}
        self.assertEqual(mr.gmail_recent(["gws"], 5, False), [])

    def test_html_only_other_charset_and_attachments(self):
        parts = [{"mimeType": "text/plain", "filename": "notes.txt", "body": {"data": b64("attached")}},
                 {"mimeType": "multipart/related", "body": {}, "parts": [
                     {"mimeType": "text/html", "headers": [{"name": "Content-Type", "value": 'text/html; charset="iso-8859-1"'}],
                      "body": {"data": b64("<style>x{}</style><p>caf\u00e9 &amp; tea</p>", "latin-1")}}]}]
        self.answers = lambda c: gmail_message("a", parts=parts)
        self.assertEqual(mr._gmail_get(["gws"], "a")["body"], "café & tea")

    def test_search_follows_pages_and_asks_for_the_whole_week(self):
        def answers(c):
            if "get" in c:
                return gmail_message(json.loads(c[-1])["id"])
            return {"messages": [{"id": "b"}]} if "pageToken" in json.loads(c[-1]) else {"messages": [{"id": "a"}], "nextPageToken": "2"}
        self.answers = answers
        self.assertEqual([m["id"] for m in mr.gmail_search(["gws"], *WEEK)], ["a", "b"])
        self.assertIn("{from:example.com to:example.com cc:example.com} after:1796601599 before:1797206400", self.params(0)["q"])


def outlook_message(i, sender="ann@example.com", **extra):
    return {"id": f"{i}/=", "internetMessageId": f"<{i}@x>", "receivedDateTime": "2026-12-09T10:00:00Z", "subject": "Hello", "isDraft": False,
            "from": {"emailAddress": {"name": "Ann", "address": sender}}, "toRecipients": [{"emailAddress": {"name": "Me", "address": "me@self.test"}}],
            "ccRecipients": [], "body": {"contentType": "html", "content": "<p>text here</p>"}, **extra}


class Outlook(Fake):
    def test_inbox(self):
        self.answers = lambda c: [{"value": [outlook_message(1), outlook_message(2, isDraft=True)]}]
        m, = mr.outlook_recent(["pwsh", "-Command"], 5, False)
        self.assertEqual((m["from"], m["body"]), ("Ann <ann@example.com>", "text here"))
        self.assertIn("'/v1.0/me/mailFolders/inbox/messages?$top=5", self.calls[0][-1])

    def test_all_folders_reads_the_whole_mailbox(self):
        self.answers = lambda c: [{"value": []}]
        mr.outlook_recent(["pwsh"], 5, True)
        self.assertIn("'/v1.0/me/messages?$filter=", self.calls[0][-1])
        self.assertIn("isDraft%20eq%20false&$top=5", self.calls[0][-1], "drafts must not use up the limit")

    def test_search_reads_bodies_only_for_the_domain(self):
        sent = outlook_message(3, "me@self.test", toRecipients=[{"emailAddress": {"address": "bob@mail.example.com"}}])
        self.answers = lambda c: [{"value": [outlook_message(1), outlook_message(2, "x@notexample.com"), sent]}] if "$filter" in c[-1] else [outlook_message(1), sent]
        self.assertEqual(len(mr.outlook_search(["pwsh"], *WEEK)), 2)
        self.assertIn("receivedDateTime%20ge%202026-12-07T00:00:00Z%20and%20receivedDateTime%20lt%202026-12-14T00:00:00Z", self.calls[0][-1])
        self.assertIn("messages/1%2F%3D?", self.calls[1][-1])
        self.assertNotIn("messages/2%2F%3D", self.calls[1][-1])

    def test_too_much_mail_is_an_error_not_a_short_list(self):
        self.answers = lambda c: [{"value": [], "@odata.nextLink": "more"}]
        with self.assertRaises(mr.MailError):
            mr.outlook_search(["pwsh"], *WEEK)

    def test_needs_a_saved_sign_in(self):
        with tempfile.TemporaryDirectory() as home, mock.patch.object(Path, "home", lambda: Path(home)), \
                mock.patch.object(mr.shutil, "which", lambda n: n if n == "pwsh" else None):
            self.assertIsNone(mr.powershell_cmd())
            (Path(home) / ".mg").mkdir()
            (Path(home) / ".mg" / "mg.authrecord.json").write_text("{}")
            self.assertEqual(mr.powershell_cmd()[0], "pwsh")


class Himalaya(Fake):
    def answers_for(self, cmd):
        if "mailbox" in cmd:
            return {"mailboxes": [{"id": "INBOX", "name": "INBOX", "role": "inbox"}, {"id": "T", "name": "Trash", "role": "trash"}, {"id": "S", "name": "Sent", "role": "sent"}]}
        if "envelope" in cmd:
            return {"envelopes": [{"id": "1", "date": "2026-12-09T10:00:00Z"}], "nextPage": None, "errors": []}
        return {"id": "1", "messageId": "1@x", "subject": "Hello", "date": "2026-12-09T10:00:00Z", "from": [{"name": None, "email": "ann@example.com"}],
                "headers": {"to": [{"name": "Me", "email": "me@self.test"}], "cc": []}, "text": "text here", "html": None}

    def test_is_used_for_outlook_when_powershell_is_not_signed_in(self):
        self.use(himalaya=["himalaya", "--json"])
        self.answers = self.answers_for
        messages, read, _ = mr.search(*WEEK, only="outlook")
        self.assertEqual((read, len(messages), messages[0]["body"]), (["outlook"], 1, "text here"))
        self.assertFalse([c for c in self.calls if "T" in c])
        self.assertFalse([c for c in self.calls if "--seen" in c])


class ProtonMail(Fake):
    def test_senders_and_recipients_are_found_and_text_mentions_are_not(self):
        mail = {"1": ("ann@example.com", "me@self.test"), "2": ("me@self.test", "bob@example.com"), "3": ("me@self.test", "x@other.test")}

        def answers(c):
            if "read" in c:
                uid = next(a for a in c if a.startswith("uid:"))[4:]
                return {"message_id": f"<{uid}@x>", "date_iso": "2026-12-09T10:00:00.000Z", "from": mail[uid][0], "to": mail[uid][1], "cc": "",
                        "subject": "Hello", "text_body": "about example.com", "html_body": ""}
            box = {"All Mail": "123", "Sent": "23"}[c[c.index("-m") + 1]]
            return [{"uid": int(u), "from": mail[u][0], "date_iso": "2026-12-09T10:00:00.000Z"} for u in box]
        self.answers = answers
        self.use(protonmail=["protonmail-cli"])
        messages, _, _ = mr.search(*WEEK)
        self.assertEqual(sorted(m["id"] for m in messages), ["1", "2"])
        searches = [c for c in self.calls if "search" in c]
        self.assertTrue(all(c[c.index("search") + 1] == "" for c in searches), "the query looks only inside message text")
        self.assertFalse([c for c in searches if "--from" in c], "--from takes minutes on a large mailbox")
        self.assertEqual(len([c for c in self.calls if "uid:1" in c]), 1)


class Combining(Fake):
    def test_one_broken_provider_does_not_hide_the_others(self):
        self.use(gmail=["gws"], protonmail=["protonmail-cli"])
        self.answers = lambda c: mr.MailError("no password") if c[0] == "protonmail-cli" else {"messages": [{"id": "a"}]} if "list" in c else gmail_message("a")
        messages, read, problems = mr.recent(5)
        self.assertEqual((len(messages), read), (1, ["gmail"]))
        self.assertIn("no password", problems["protonmail"])
        self.assertTrue(problems["outlook"].startswith("not set up"))

    def test_a_forwarded_copy_is_shown_once(self):
        self.use(gmail=["gws"], protonmail=["protonmail-cli"])
        copy = {"message_id": "<a@x>", "date_iso": "2025-12-09T10:00:00Z", "from": "ann@example.com", "to": "me@self.test", "subject": "Hello", "text_body": "hi"}
        self.answers = lambda c: (copy if "read" in c else [{"uid": 1}]) if c[0] == "protonmail-cli" else {"messages": [{"id": "a"}]} if "list" in c else gmail_message("a")
        self.assertEqual(len(mr.recent(5)[0]), 1)

    def test_only_read_commands_are_ever_run(self):
        source = Path(mr.__file__).read_text(encoding="utf-8")
        self.assertEqual(set(re.findall(r"-Method (\w+)", source)), {"GET"})
        self.assertEqual(set(re.findall(r'_gmail\(tool, "(\w+)"', source)), {"list", "get"})
        self.assertEqual(set(re.findall(r'"(?:mail|message|mailbox)", "(\w+)"', source)), {"list", "read", "search"})
        self.assertEqual(set(re.findall(r'_himalaya_page\(tool, "(\w+)"', source)), {"list", "search"})
        self.assertNotIn("--seen", source)


class Commands(Fake):
    def inbox(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["comms.py", "inbox", *argv]), mock.patch.object(comms, "find_vault", lambda: None), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            return comms.main(), out.getvalue(), err.getvalue()

    def test_inbox_needs_no_vault_or_client(self):
        self.use(gmail=["gws"])
        self.answers = lambda c: {"messages": [{"id": "a"}]} if "list" in c else gmail_message("a")
        code, out, err = self.inbox()
        self.assertEqual((code, err), (0, ""))
        self.assertIn("plain café", out)

    def test_inbox_with_no_tool_says_what_to_set_up(self):
        self.use()
        code, _, err = self.inbox()
        self.assertEqual(code, 3)
        for word in ("gws auth login", "Connect-MgGraph", "protonmail-cli config init", "connector"):
            self.assertIn(word, err)

    def test_connector_mail_is_filed_like_any_other(self):
        rows = [{"date": "2026-12-09T10:00:00+02:00", "from": "Ann <ann@example.com>", "to": "me@self.test", "subject": "Re: Hello", "body": "yes\n\nOn Dec 8, 2026 Me wrote:\nold"},
                {"date": "2026-12-10T10:00:00Z", "from": "x@other.test", "subject": "No", "body": "no"}]
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "mail.json"
            f.write_text(json.dumps(rows), encoding="utf-8")
            mail = mr.from_file(str(f))
            f.write_text('[{"from": "a@b.c"}]', encoding="utf-8")
            with self.assertRaises(mr.MailError):
                mr.from_file(str(f))
        threads = []
        client = mock.Mock(sources={"email_domains": ["example.com"]}, contact_links=[])
        client.name = client.folder_name = "Acme"
        with mock.patch.object(comms, "summarise_week", lambda *a: threads.extend(a[4]) or ""), mock.patch.object(comms, "vault_write", lambda *a: None), \
                contextlib.redirect_stderr(io.StringIO()):
            comms._sync_one_week(None, client, [], date(2026, 12, 7), date(2026, 12, 13), "2026-12", "W1", mail)
        self.assertEqual([(t["subject"], t["msgs"][0]["body"], t["msgs"][0]["date_iso"]) for t in threads], [("Hello", "yes", "2026-12-09T08:00:00Z")])


if __name__ == "__main__":
    unittest.main()
