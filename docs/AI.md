# AI assistant

Open the assistant from the AI button at the top right of Ferrix or press
**⌘J** on macOS or **Ctrl+J** on Windows and Linux. The button stays available
even before you configure a model. There is no global AI switch or per-connection
switch. You can change pages or collapse the panel while a request runs. Use
**Stop** to interrupt it.

**Ask** is the default for new conversations. It can explain a command without
access to a live Redis server. **Agent** can use Redis tools on the targets you
select. Both modes send your input to the selected model provider. For sensitive
work, read [What Ferrix saves](#what-ferrix-saves) before entering any data.

## Set up a model

1. Open **Settings → AI assistant** from the empty panel. Add a provider and
   choose the protocol its endpoint accepts. Presets for compatible services
   use one of the three protocols below.
2. Enter the base URL or select the full URL option for a custom request path.
   Use HTTPS. HTTP is limited to loopback addresses. Leave credentials, query
   strings and fragments out of the URL.
3. Choose Bearer, `x-api-key` or no authentication. Enter any required API key
   and custom headers in their own fields. For a local endpoint without a key,
   select no authentication. Check the proxy and timeout before testing.
4. Add the model by ID or fetch the provider's model list. Use manual entry if
   a custom route has no discoverable model list. Enable the provider and model,
   save and select the model in the panel. Testing and fetching models contact
   the configured endpoint.
5. Try **Ask** with “What does a TTL of -1 mean?” No Redis connection is
   required. For **Agent**, choose a model that supports tool calls.

| Protocol | Example full request URL |
| --- | --- |
| OpenAI Chat Completions | `https://example.com/v1/chat/completions` |
| OpenAI Responses | `https://example.com/v1/responses` |
| Anthropic Messages | `https://example.com/v1/messages` |

The URLs illustrate the paths only. Use your provider's host and API version.
Check model capabilities before attaching images or enabling reasoning. Model
options can override global defaults and conversation options take precedence
over model settings. Usage and estimated costs depend on token counts reported
by the provider and the prices you enter per million tokens.

## Use the panel

With focus in the panel, press **Enter** to send, **Shift+Enter** for a new
line and **Esc** to stop. Use **⌘** on macOS or **Ctrl** on Windows and Linux
with **N** for a new conversation, **Shift+H** for history, **Shift+M** for
models or **L** to clear the current conversation. These are the default
shortcuts. The [Workspace terminal](CLI.md) uses **⌘⇧J** or **Ctrl+Shift+J**.

Search history to reopen a conversation, pin it or export it as Markdown or
JSON. A conversation export can include sensitive content. To try a different
approach, branch from a message. When a conversation grows long, compact it
to summarize earlier messages. Review important details before relying on a
summary.

## Choose what to share

Review the draft, context and attachments before sending. For example, add the
output of a failed command and ask for an explanation. A shortcut that fills in
a draft gives you a chance to remove sensitive values. **Ask** can see everything
you include even though it cannot call Redis tools. Attach up to eight files
per message, at most 5 MiB each and 10 MiB combined. Use PNG, JPEG, WebP or GIF
for images and UTF-8 for text such as JSON, CSV, logs and Redis command files.

Treat attachments, Key values, tool results and model suggestions as untrusted.
Review images yourself. Text redaction can miss sensitive values, especially in
free-form logs. Add redaction rules for sensitive fields and Keys in settings.
For example, `user:*:secret` matches Keys such as `user:42:secret`. Never paste
credentials into messages, templates or instructions.
When changing providers, review any request to share earlier messages or a
summary with the new provider, including in **Ask**. Start a new conversation to
keep the earlier context separate.

## Work with Redis in Agent mode

Select the connection and database in the conversation. You can bind more than
one target, for example to compare the TTL of the same Key in two databases.
Check each target before granting access. Switching Workspaces does not retarget
the conversation. Agent uses a separate Redis session and leaves the Workspace
and [Console](CLI.md) database selections alone.

| Request | What to check |
| --- | --- |
| Read access | Confirm the provider, connection and database. Allow for this turn or this conversation, or deny. A grant can expose Key names, values and server data to the provider. |
| Known write | Check the exact command, target, arguments, proposed changes and expiry. Each write needs its own approval. |
| Unknown command | Deny unless you understand its effects on this server. It may modify or delete data. Each invocation needs separate risk approval. It cannot be approved in bulk or remembered. |
| Blocked command | Ferrix refuses known dangerous commands even if you ask it to proceed. Examples include `FLUSHALL`, `FLUSHDB`, `SHUTDOWN`, `CONFIG SET`, `ACL SETUSER`, `MODULE`, `REPLICAOF`, `DEBUG`, `KEYS` and Lua or Function execution. |

Use the approval controls in the panel. Typing “yes” cannot authorize a tool.
Read permission is scoped to the conversation, provider, connection and
database. Revoke it when finished. Reopening saved history does not restore
live access. Agent has no shell, arbitrary network tool or MCP integration.

Check sampling and truncation indicators before drawing conclusions. A scan
can omit Keys. Default budgets allow 20 tool calls, 32 KiB of results and
three minutes per turn, with a 10-second timeout per tool and a SCAN count
of 100. If a budget is reached, review progress before continuing.
Stopping a request cannot undo a write. If the outcome is unknown, inspect the
target in the Workspace before trying again. Ferrix does not replay the write.

Requesting execution from a code block in Agent mode requires one command,
one target and explicit approval, even for a read. Inserting a command into
the Console leaves it in the input for you to edit. Commands you run there follow the
[CLI rules](CLI.md#commands-and-connection-state) outside Agent approval.

## What Ferrix saves

- **Regular conversations** are stored in **plaintext** in
  `${dataDir}/app.sqlite3`. Drafts, messages, attachments, summaries and tool
  output may contain business data. Anyone with access to the database or a
  backup can read them even when KeePass is locked.
- **Temporary conversations** stay in memory. Start one before entering data
  you want to keep out of local history. The provider still receives requests
  and may retain them. Files you export or copies you make are separate.
- **History** can be cleared. Delete an individual conversation or clear the
  history to remove saved conversations. Deleting a provider leaves history
  intact. Usage statistics have a separate reset. Ferrix has no independent
  audit log. Clearing local history cannot erase backups or provider records.
- **Provider secrets** use the shared [credential vault](CREDENTIALS.md#ai-provider-credentials).
  Configuration exports exclude credentials, vault references, conversation
  history and grants. Review instructions and templates before sharing an
  export. Imported providers start disabled and need their own credentials.
