"""
Read mail from Gmail, Outlook and ProtonMail through their command-line tools.

Read-only: nothing here sends, marks, moves or deletes a message. `comms.py`
uses it for client rollups and for its `inbox` command, which needs no client.

Every provider returns the same message shape:
  {provider, id, message_id, date_iso (UTC), from, to, subject, body}

A provider that cannot be read raises MailError, so an empty list always means
"no mail" and never "could not look".
"""

from __future__ import annotations

import base64
import html
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

Message = dict[str, Any]
# A full page of a busy week; the cap stops a runaway loop, and hitting it is an error.
MAX_MESSAGES = 2000

SETUP = {
    "gmail": "Gmail: install the `gws` command (`npm install -g @googleworkspace/cli`), then run `gws auth login` in your own terminal.",
    "outlook": (
        "Outlook: in PowerShell, run `Install-Module Microsoft.Graph.Authentication -Scope CurrentUser`, then "
        "`Connect-MgGraph -Scopes Mail.Read,User.Read` in your own terminal. Without PowerShell, set up "
        "Himalaya 3 or later (https://github.com/pimalaya/himalaya)."
    ),
    "protonmail": "ProtonMail: start Proton Mail Bridge, run `npm install -g protonmail-cli`, then `protonmail-cli config init`. PROTONMAIL_CLI can point to a copy you already have.",
}


class MailError(Exception):
    """A provider could not be read."""


# ---------------------------------------------------------------------------
# Running the tools
# ---------------------------------------------------------------------------

def _run(cmd: list[str], timeout: int = 180, ok: tuple[int, ...] = (0,)) -> str:
    """stdout of a read command. Raises MailError when it fails."""
    try:
        res = subprocess.run(
            cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise MailError(f"{Path(cmd[0]).name} did not run: {type(e).__name__}") from e
    if res.returncode not in ok:
        why = " ".join((res.stderr.strip() or res.stdout).split())
        try:
            why = str(json.loads(why)["error"])
        except (ValueError, KeyError, TypeError):
            pass
        raise MailError(why[:400] or f"exit code {res.returncode}")
    return res.stdout


def _json(text: str) -> Any:
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise MailError("the tool's answer was not JSON") from e


def _command(found: str, package_script: str) -> list[str]:
    """Run an npm-installed tool through node on Windows.

    npm installs a .cmd file there, and cmd.exe mangles the quotes in JSON
    arguments, so the script behind it is started directly.
    """
    if found.lower().endswith((".cmd", ".bat", ".ps1")):
        script = Path(found).parent / "node_modules" / package_script
        if script.is_file():
            return ["node", str(script)]
    return ["node", found] if found.endswith(".js") else [found]


def gws_cmd() -> list[str] | None:
    found = shutil.which("gws")
    return _command(found, "@googleworkspace/cli/run.js") if found else None


def protonmail_cmd() -> list[str] | None:
    """The command that runs protonmail-cli, or None when it is not installed.

    Order: $PROTONMAIL_CLI, then PATH, then the source checkouts that
    skills/setup/scripts/detect-env.py looks for.
    """
    override = os.environ.get("PROTONMAIL_CLI")
    if override:
        found = str(Path(override).expanduser()) if Path(override).expanduser().is_file() else shutil.which(override)
    else:
        found = shutil.which("protonmail-cli") or next(
            (str(p) for p in (
                Path.home() / ".claude/scripts/protonmail-cli/dist/cli.js",
                Path.home() / "code/protonmail-cli/dist/cli.js",
            ) if p.is_file()), None)
    return _command(found, "protonmail-cli/dist/cli.js") if found else None


def powershell_cmd() -> list[str] | None:
    """PowerShell, once the person has signed in to Microsoft Graph.

    Connect-MgGraph keeps its sign-in record in ~/.mg. Without that file it
    would open a sign-in window, which a background shell cannot show.
    """
    if not (Path.home() / ".mg" / "mg.authrecord.json").is_file():
        return None
    found = shutil.which("pwsh") or shutil.which("powershell")
    return [found, "-NoProfile", "-NonInteractive", "-Command"] if found else None


def himalaya_cmd() -> list[str] | None:
    found = shutil.which("himalaya")
    return [found, "--json"] if found else None


# ---------------------------------------------------------------------------
# Shared message helpers
# ---------------------------------------------------------------------------

def html_to_text(markup: str) -> str:
    s = re.sub(r"<(style|script|head)\b[\s\S]*?</\1>", "", markup, flags=re.I)
    s = re.sub(r"<br\s*/?>|</(p|div|li|tr)>", "\n", s, flags=re.I)
    s = html.unescape(re.sub(r"<[^>]+>", "", s)).replace("\xa0", " ")
    s = re.sub(r"[ \t]+", " ", s)
    s = re.sub(r"\n[ \t]+", "\n", s)
    return re.sub(r"\n{3,}", "\n\n", s).strip()


def addresses(raw: str | None) -> list[str]:
    return [a.lower() for a in re.findall(r"[\w.+\-']+@[\w.\-]+", raw or "")]


def utc_iso(value: str | datetime | None) -> str:
    """Any provider's date as UTC ISO text, or "" when it cannot be read."""
    if not value:
        return ""
    if not isinstance(value, datetime):
        try:
            value = datetime.fromisoformat(re.sub(r"\.\d+", "", value).replace("Z", "+00:00"))
        except ValueError:
            try:
                value = parsedate_to_datetime(value)
            except (TypeError, ValueError):
                return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _in_domain(addr: str, domain: str) -> bool:
    host = addr.rsplit("@", 1)[-1]
    return host == domain or host.endswith("." + domain)


def matches(m: Message, domains: list[str], since: date | None, before: date | None) -> bool:
    """True when the sender or a recipient is in one of the domains, in [since, before)."""
    day = m["date_iso"][:10]
    if since and day < since.isoformat() or before and day >= before.isoformat():
        return False
    if not domains:
        return True
    people = addresses(m["from"]) + addresses(m["to"])
    return any(_in_domain(a, d.lower().lstrip("@")) for a in people for d in domains)


def _each(read: Callable[[Any], Message], ids: list[Any]) -> list[Message]:
    """Read several messages at once, because every read starts the tool again."""
    with ThreadPoolExecutor(4) as pool:
        return list(pool.map(read, ids))


def _message(provider: str, **f: Any) -> Message:
    return {
        "provider": provider,
        "id": str(f.get("id") or ""),
        "message_id": str(f.get("message_id") or "").strip("<> "),
        "date_iso": utc_iso(f.get("date")),
        "from": f.get("sender") or "",
        "to": f.get("to") or "",
        "subject": f.get("subject") or "(no subject)",
        "body": (f.get("text") or "").strip() or html_to_text(f.get("markup") or ""),
    }


def _capped(items: list[Any]) -> list[Any]:
    if len(items) > MAX_MESSAGES:
        raise MailError(f"more than {MAX_MESSAGES} messages in this period; use a shorter one")
    return items


# ---------------------------------------------------------------------------
# Gmail (gws)
# ---------------------------------------------------------------------------

def _gmail(tool: list[str], method: str, **params: Any) -> dict[str, Any]:
    out = _run([*tool, "gmail", "users", "messages", method, "--params", json.dumps({"userId": "me", **params})])
    return _json(out)


def _gmail_bodies(part: dict[str, Any], found: dict[str, str]) -> dict[str, str]:
    """The first text/plain and text/html parts that are not attachments."""
    kind = part.get("mimeType", "")
    data = (part.get("body") or {}).get("data")
    if data and not part.get("filename") and kind in ("text/plain", "text/html") and kind not in found:
        headers = {h["name"].lower(): h["value"] for h in part.get("headers") or []}
        charset = re.search(r'charset="?([\w.\-]+)', headers.get("content-type", ""), re.I)
        raw = base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))
        try:
            found[kind] = raw.decode(charset.group(1) if charset else "utf-8", "replace")
        except LookupError:
            found[kind] = raw.decode("utf-8", "replace")
    for child in part.get("parts") or []:
        _gmail_bodies(child, found)
    return found


def _gmail_get(tool: list[str], msg_id: str) -> Message:
    d = _gmail(tool, "get", id=msg_id, format="full")
    payload = d.get("payload") or {}
    h = {x["name"].lower(): x["value"] for x in payload.get("headers") or []}
    bodies = _gmail_bodies(payload, {})
    sent = datetime.fromtimestamp(int(d["internalDate"]) / 1000, timezone.utc) if d.get("internalDate") else h.get("date")
    return _message(
        "gmail", id=msg_id, message_id=h.get("message-id"), date=sent, sender=h.get("from"),
        to=", ".join(filter(None, (h.get("to"), h.get("cc")))), subject=h.get("subject"),
        text=bodies.get("text/plain"), markup=bodies.get("text/html"),
    )


def gmail_recent(tool: list[str], limit: int, everywhere: bool) -> list[Message]:
    q = "-in:drafts -in:chats" if everywhere else "in:inbox"
    # An empty result has no `messages` field at all.
    found = _gmail(tool, "list", maxResults=limit, q=q).get("messages") or []
    return _each(lambda m: _gmail_get(tool, m["id"]), found[:limit])


def gmail_search(tool: list[str], domains: list[str], since: date, before: date) -> list[Message]:
    epoch = lambda d: int(datetime(d.year, d.month, d.day, tzinfo=timezone.utc).timestamp())
    people = " ".join(f"from:{d} to:{d} cc:{d}" for d in domains)
    # Braces mean OR. Seconds are used because Gmail reads plain dates as Pacific time.
    params: dict[str, Any] = {
        "maxResults": 500,
        "q": f"{{{people}}} after:{epoch(since) - 1} before:{epoch(before)} -in:drafts -in:chats",
    }
    ids: list[str] = []
    while True:
        page = _gmail(tool, "list", **params)
        ids += [m["id"] for m in page.get("messages") or []]
        _capped(ids)
        if not page.get("nextPageToken"):
            return _each(lambda i: _gmail_get(tool, i), ids)
        params["pageToken"] = page["nextPageToken"]


# ---------------------------------------------------------------------------
# Outlook (Microsoft Graph PowerShell)
# ---------------------------------------------------------------------------

GRAPH_HEADERS = "id,internetMessageId,receivedDateTime,from,toRecipients,ccRecipients,subject,isDraft"


def _graph(tool: list[str], urls: list[str], follow: bool = False) -> list[dict[str, Any]]:
    """GET each Microsoft Graph address, following result pages when asked."""
    listed = ",".join("'" + u.replace("'", "''") + "'" for u in urls)
    script = (
        "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; "
        "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; "
        "Import-Module Microsoft.Graph.Authentication; "
        "Connect-MgGraph -Scopes 'Mail.Read','User.Read' -ContextScope CurrentUser -NoWelcome | Out-Null; "
        f"$out=@(); foreach($u in @({listed})) {{ $n=0; while($u) {{ "
        "$r=Invoke-MgGraphRequest -Method GET -Uri $u -OutputType Json; $out+=$r; $n++; "
        + (f"$u=if($n -le {MAX_MESSAGES // 100}) {{ ($r | ConvertFrom-Json).'@odata.nextLink' }} " if follow else "$u=$null ")
        + "} }; '[' + ($out -join ',') + ']'"
    )
    return _json(_run([*tool, script]))


def _outlook_message(d: dict[str, Any]) -> Message:
    person = lambda p: "{name} <{address}>".format(
        name=(p or {}).get("emailAddress", {}).get("name") or "", address=(p or {}).get("emailAddress", {}).get("address") or "",
    ).strip()
    body = d.get("body") or {}
    return _message(
        "outlook", id=d["id"], message_id=d.get("internetMessageId"), date=d.get("receivedDateTime"),
        sender=person(d.get("from")) if d.get("from") else "",
        to=", ".join(person(p) for p in (d.get("toRecipients") or []) + (d.get("ccRecipients") or [])),
        subject=d.get("subject"),
        **({"text": body.get("content")} if body.get("contentType") == "text" else {"markup": body.get("content")}),
    )


def outlook_recent(tool: list[str], limit: int, everywhere: bool) -> list[Message]:
    # Drafts are left out by the filter, so they don't use up the limit. Graph
    # wants the sorted field first in a filter, hence the date that matches all.
    folder = (
        "/v1.0/me/messages?$filter=receivedDateTime%20ge%201900-01-01T00:00:00Z%20and%20isDraft%20eq%20false&"
        if everywhere else "/v1.0/me/mailFolders/inbox/messages?"
    )
    page = _graph(tool, [f"{folder}$top={limit}&$orderby=receivedDateTime%20desc&$select={GRAPH_HEADERS},body"])
    return [_outlook_message(d) for d in page[0].get("value") or [] if not d.get("isDraft")]


def outlook_search(tool: list[str], domains: list[str], since: date, before: date) -> list[Message]:
    # Graph refuses a filter on the sender's domain, so the week's headers are
    # listed first and bodies are read only for the messages that match.
    window = f"receivedDateTime%20ge%20{since}T00:00:00Z%20and%20receivedDateTime%20lt%20{before}T00:00:00Z"
    pages = _graph(tool, [f"/v1.0/me/messages?$top=100&$filter={window}&$select={GRAPH_HEADERS}"], follow=True)
    heads = _capped([d for p in pages for d in p.get("value") or []])
    if pages and pages[-1].get("@odata.nextLink"):
        raise MailError(f"more than {MAX_MESSAGES} messages in this period; use a shorter one")
    wanted = [d["id"] for d in heads if not d.get("isDraft") and matches(_outlook_message(d), domains, since, before)]
    out: list[Message] = []
    for i in range(0, len(wanted), 40):  # keeps the command under Windows' length limit
        urls = [f"/v1.0/me/messages/{quote(m, safe='')}?$select={GRAPH_HEADERS},body" for m in wanted[i:i + 40]]
        out += [_outlook_message(d) for d in _graph(tool, urls)]
    return out


# ---------------------------------------------------------------------------
# Himalaya (Outlook without PowerShell, or any other mailbox set up in it)
# ---------------------------------------------------------------------------

def _himalaya_page(tool: list[str], *args: str) -> dict[str, Any]:
    # Exit 3 means the page is complete except for messages it could not parse.
    page = _json(_run([*tool, "envelope", *args], ok=(0, 3)))
    if page.get("errors"):
        print(f"  [warn] himalaya: {len(page['errors'])} message(s) could not be read", file=sys.stderr)
    return page


def _himalaya_get(tool: list[str], mailbox: str, msg_id: str) -> Message:
    d = _json(_run([*tool, "message", "read", "-m", mailbox, "--", msg_id]))
    people = lambda l: ", ".join(f"{p.get('name') or ''} <{p.get('email') or ''}>".strip() for p in l or [])
    h = d.get("headers") or {}
    return _message(
        "himalaya", id=msg_id, message_id=d.get("messageId"), date=d.get("date"), sender=people(d.get("from")),
        to=people((h.get("to") or []) + (h.get("cc") or [])), subject=d.get("subject"), text=d.get("text"), markup=d.get("html"),
    )


def _himalaya_mailboxes(tool: list[str]) -> list[str]:
    skip = {"drafts", "trash", "junk", "spam"}
    boxes = _json(_run([*tool, "mailbox", "list"])).get("mailboxes") or []
    return [b["id"] for b in boxes if (b.get("role") or "").lower() not in skip and b["name"].lower() not in skip]


def himalaya_recent(tool: list[str], limit: int, everywhere: bool) -> list[Message]:
    found: list[tuple[str, str, str]] = []
    for box in _himalaya_mailboxes(tool) if everywhere else ["inbox"]:
        page = _himalaya_page(tool, "list", "-m", box, "-s", str(limit))
        found += [(utc_iso(e.get("date")), box, e["id"]) for e in page.get("envelopes") or []]
    return _each(lambda f: _himalaya_get(tool, f[1], f[2]), sorted(found, reverse=True)[:limit])


def himalaya_search(tool: list[str], domains: list[str], since: date, before: date) -> list[Message]:
    # One day wider on both sides, because it reads days in the local time zone.
    window = f"date:{since - timedelta(days=1)}..{before + timedelta(days=1)}"
    out: list[Message] = []
    for box in _himalaya_mailboxes(tool):
        ids: dict[str, None] = {}
        for d in domains:
            more: list[str] = []
            while True:
                page = _himalaya_page(tool, "search", "-m", box, "-s", "100", *more, f"{window} with:@{d.lstrip('@')}")
                ids.update((e["id"], None) for e in page.get("envelopes") or [])
                _capped(list(ids))
                if not page.get("nextPage"):
                    break
                more = ["--page-token", str(page["nextPage"])]
        out += _each(lambda i: _himalaya_get(tool, box, i), list(ids))
    return out


# ---------------------------------------------------------------------------
# ProtonMail (protonmail-cli, through Proton Mail Bridge)
# ---------------------------------------------------------------------------

def _proton_get(tool: list[str], mailbox: str, uid: Any) -> Message:
    d = _json(_run([*tool, "--json", "mail", "read", f"uid:{uid}", "-m", mailbox]))
    people = lambda v: ", ".join(v) if isinstance(v, list) else v or ""
    return _message(
        "protonmail", id=uid, message_id=d.get("message_id"), date=d.get("date_iso"), sender=d.get("from"),
        to=", ".join(filter(None, (people(d.get("to")), people(d.get("cc"))))), subject=d.get("subject"),
        text=d.get("text_body"), markup=d.get("html_body"),
    )


def protonmail_recent(tool: list[str], limit: int, everywhere: bool) -> list[Message]:
    box = "All Mail" if everywhere else "INBOX"
    found = _json(_run([*tool, "--json", "mail", "list", "-m", box, "-n", str(limit)]))
    return _each(lambda m: _proton_get(tool, box, m["uid"]), found[:limit])


def protonmail_search(tool: list[str], domains: list[str], since: date, before: date) -> list[Message]:
    # Only dates are searched. The tool's own query looks inside message text
    # alone, and its --from search of All Mail can take minutes. The list names
    # each sender but no recipient, so sent mail is read to see who it went to.
    def search(box: str) -> list[dict[str, Any]]:
        return _capped(_json(_run([*tool, "--json", "mail", "search", "", "-m", box,
                                   "--since", since.isoformat(), "--before", before.isoformat()])))

    received = [m["uid"] for m in search("All Mail") if matches({**m, "to": ""}, domains, None, None)]
    sent = [m["uid"] for m in search("Sent")]
    return _each(lambda u: _proton_get(tool, "All Mail", u), received) + _each(lambda u: _proton_get(tool, "Sent", u), sent)


# ---------------------------------------------------------------------------
# Choosing and combining providers
# ---------------------------------------------------------------------------

Provider = tuple[Callable[[], "list[str] | None"], Callable[..., list[Message]], Callable[..., list[Message]]]
PROVIDERS: dict[str, Provider] = {
    "gmail": (gws_cmd, gmail_recent, gmail_search),
    "outlook": (powershell_cmd, outlook_recent, outlook_search),
    "protonmail": (protonmail_cmd, protonmail_recent, protonmail_search),
}
HIMALAYA: Provider = (himalaya_cmd, himalaya_recent, himalaya_search)
NAMES = tuple(PROVIDERS)


def _read(only: str | None, how: int, *args: Any) -> tuple[list[Message], list[str], dict[str, str]]:
    """(messages newest first, providers read, {provider: why it was not read})."""
    messages: list[Message] = []
    read: list[str] = []
    problems: dict[str, str] = {}

    def one(name: str) -> tuple[list[Message] | None, str]:
        provider = PROVIDERS[name]
        tool = provider[0]()
        if not tool and name == "outlook":
            provider = HIMALAYA
            tool = provider[0]()
        if not tool:
            return None, f"not set up. {SETUP[name]}"
        try:
            return provider[how](tool, *args), ""
        except MailError as e:
            return None, f"could not be read ({e}). {SETUP[name]}"

    names = [only] if only else list(NAMES)
    with ThreadPoolExecutor(len(names)) as pool:
        for name, (found, problem) in zip(names, pool.map(one, names)):
            if found is None:
                problems[name] = problem
            else:
                messages += found
                read.append(name)
    # The same message can sit in two folders, or in two accounts that forward.
    unique: dict[Any, Message] = {}
    for m in messages:
        unique.setdefault(m["message_id"] or (m["provider"], m["id"]), m)
    return sorted(unique.values(), key=lambda m: m["date_iso"], reverse=True), read, problems


def recent(limit: int, only: str | None = None, everywhere: bool = False) -> tuple[list[Message], list[str], dict[str, str]]:
    messages, read, problems = _read(only, 1, limit, everywhere)
    return messages[:limit], read, problems


def search(domains: list[str], since: date, before: date, only: str | None = None) -> tuple[list[Message], list[str], dict[str, str]]:
    """Messages from or to the given domains in [since, before)."""
    messages, read, problems = _read(only, 2, domains, since, before)
    return [m for m in messages if matches(m, domains, since, before)], read, problems


def from_file(path: str) -> list[Message]:
    """Messages a mail connector returned, saved as a JSON list.

    Each needs date, from, subject and body; to, id and message_id are optional.
    """
    try:
        rows = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        raise MailError(f"{path} is not a readable JSON file") from e
    if not isinstance(rows, list):
        raise MailError(f"{path} must hold a list of messages")
    out = []
    for i, r in enumerate(rows):
        m = _message("connector", id=r.get("id") or i, message_id=r.get("message_id"), date=r.get("date"),
                     sender=r.get("from"), to=r.get("to"), subject=r.get("subject"), text=r.get("body"))
        if not m["date_iso"] or not m["from"]:
            raise MailError(f"{path}: message {i + 1} needs a date and a from")
        out.append(m)
    return out
