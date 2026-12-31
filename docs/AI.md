# AI assistant

Open the assistant from the AI button at the top right of Ferrix or press
**⌘J** on macOS or **Ctrl+J** on Windows and Linux. The button stays available
even before you configure a model. There is no global AI switch or per-connection
switch. You can change pages or collapse the panel while a request runs. Use
**Stop** to interrupt it.

**Ask** is the default for new conversations. It answers general questions without
a Redis connection. With a bound target and a tool-capable model, it can request
permission to read live data. **Agent** can also propose changes for your approval.
Both modes send your input to the selected model provider. For sensitive
work, read [What Ferrix saves](#what-ferrix-saves) before entering any data.

## Set up a model

1. Open **Settings → AI assistant** from the empty panel. Select a built-in
   provider and turn on its switch in the right pane. Enter the API key and
   press **Enter** or leave the field. Ollama and LM Studio use local addresses without a key
   by default. For a custom provider, click **+** beside provider search.
2. For a custom provider, enter a name and select the protocol. Enter the
   base URL or select **Full URL** for a custom request path. Use HTTPS. HTTP is
   limited to loopback addresses. Leave credentials, query strings and fragments
   out of the URL.
3. Choose Bearer, `x-api-key` or **No key** for the custom provider. Enter any
   required API key in its own field. Click **Back to list** to return to the
   new provider, which Ferrix selects automatically.
4. Click **Fetch** in the provider's model list.
   Search the results and turn on the models you want, or use **+** to enter
   a model ID manually. Ferrix fills in the limits, capabilities, reasoning
   levels and prices the provider reports. Manual edits take precedence.
   Click the lightning bolt in a model's action group to test latency. The test
   uses a few tokens and may incur charges, even for a disabled model. A tooltip
   shows the result automatically. Times under 500 ms appear in green, times
   from 500 to 1,499 ms in amber, and times of 1,500 ms or more and failures in
   red. Hover over the lightning bolt to see the result again or click to retest.
   To chat, enable the provider
   and model, then select the model beside the paper plane button in the
   chat panel. The picker opens above the button. Expand or collapse providers,
   search by provider or model, or choose **Manage models** to open AI settings.
   With **Default model** set to **Auto**, new chats use the most recently
   used model that is still enabled, or the first enabled model if none of
   the recent models are available. A starred default takes priority when available.
5. Use the mode dropdown below the message input to switch between **Ask**
   and **Agent**. Try **Ask** with “What does a TTL of -1 mean?” No Redis
   connection is required. Choose a model that supports tool calls for live
   Redis queries in either mode.

Select a saved provider to edit its name, API key and URL in the right pane.
Ferrix automatically saves valid provider and model edits. Confirming a new
request destination clears the old API key, custom headers and proxy password.
Click a model's sliders to open **Model options** and adjust its capabilities,
limits and pricing.
To remove a model, click **Remove model** beside its ID and confirm.

Select the reasoning levels accepted by the model to limit the chat menu.
Leave all levels unselected to use the protocol defaults. Image output and
embeddings are capability labels in the model list. They do not add generation
or embedding requests to chat. Cache reads and writes use the input rate when
their individual prices are blank.
**Duplicate** creates a disabled provider without the original secrets.
**Delete** asks for confirmation.

**Select all** and **Invert** apply to every model matching the search.
Use the star to set or clear the default model.

| Protocol | Example full request URL |
| --- | --- |
| OpenAI Chat Completions | `https://example.com/v1/chat/completions` |
| OpenAI Responses | `https://example.com/v1/responses` |
| Anthropic Messages | `https://example.com/v1/messages` |

OpenRouter's `pricing` rates for input, output, cache reads and cache writes
are converted from USD per token to USD per million tokens. Zero means free.
Missing, invalid or variable prices leave the corresponding field unchanged.
These are base rates. Conditional discounts and tiered pricing can change
what the provider actually bills.

Ferrix caches the last successful model list for each saved provider on this device.
Reopening the provider shows the list offline, including models you haven't enabled.
Click **Fetch** to refresh it. A failed request keeps the previous list. Changing
the endpoint or credentials clears the old list. Deleting a provider also removes
its cached list.

**Fetch** sends a single `GET` request to the provider's `/models`
path using the configured authentication and proxy. For example, a base URL
of `https://example.com/api/v1` uses `https://example.com/api/v1/models`.
A bare host uses `/v1/models`. **Full URL** sends tests and chats to
the exact path you enter. If it lacks the protocol's usual suffix, Ferrix
cannot infer a safe `/models` endpoint. Add the model by ID in that case.

### Model parameters

With streaming enabled, Ferrix displays text as it arrives from the provider.
If a gateway buffers the response or returns a single JSON document, the
answer appears all at once. Check that the gateway forwards server-sent events
as the model generates them.

Set parameters for the current chat under **Parameters and instructions**.
Leave a field blank to use the model default. Ferrix ignores global parameters
from older preferences and imported configurations.
Enable reasoning only for a supported model with **Reasoning** set to **Auto**
or **Yes**. For Anthropic Messages, leave **Temperature** and **Top P** blank
when thinking is enabled and choose one of the following options.

- For a manual budget, set **Thinking tokens** to at least 1,024 and less than
  **Max output tokens**. Leave **Reasoning effort** unset at every level.
  **None** explicitly disables thinking and conflicts with a manual budget.
- For adaptive thinking, leave **Thinking tokens** blank and select **Low**,
  **Medium**, **High** or **Maximum** for **Reasoning effort**.

**Thinking tokens** applies only to Anthropic Messages. Leave it blank for
both OpenAI protocols. Usage and estimated costs depend on token counts
reported by the provider and the USD prices you enter per million tokens.

## Usage statistics

In AI settings, open **Usage**. **Today** shows hours and **All time** shows
months. **Last 7 days**, **Last 30 days** and **This month** show daily usage.
Both rolling ranges include today and follow local calendar dates across month
and year boundaries. Some older days have totals without a full model breakdown.

Click a count to hide or show its line. At least one metric stays selected. When comparing
messages with tokens, read tokens on the left and messages on the right.
Hover over the chart or use the arrow keys to compare values at the same time.

The table below the chart lists requests, estimated cost and token counts for
each model and provider. Scroll horizontally to compare cache reads, writes
and reasoning tokens. The model and provider stay visible on the left.

Each chat turn counts as one message when the model first responds. Additional
agent steps, titles and summaries contribute to requests and tokens only.
Cache reads and writes are included in input tokens. Older totals remain
available, but message counts and trends start with the update that introduced
these statistics. **Reset all usage** clears both totals and trends.

## Use the panel

With focus in the panel, press **Enter** to send, **Shift+Enter** for a new
line and **Esc** to stop. Use **⌘** on macOS or **Ctrl** on Windows and Linux
with **N** for a new conversation, **Shift+H** for history, **Shift+M** for
models or **L** to focus the message input. These are the default
shortcuts. The [Workspace terminal](CLI.md) uses **⌘⇧J** or **Ctrl+Shift+J**.

Type `/` to see commands. **Tab** completes a command. Press **Enter** to run
it or click a suggestion. If you dismiss suggestions with **Esc**, the next
submit shows them again before running a command. `/help` shows commands
and shortcuts above the input.
`/settings` opens AI settings over the current chat. Use `/new`, `/model`,
`/ask` or `/agent` to start a chat, pick a model or switch modes. Search **Chat history**
to reopen, rename or pin a conversation. Opening the panel or starting a blank
chat leaves history unchanged. Unsent text and attachments appear as drafts.
Hover over your message and click **Edit message** to load its text into the
message input. **Cancel** or **Esc** restores your unsent draft. Sending the
edit creates a new branch with the original message's attachments. Regenerating
a reply also starts a new branch. Use **Branch from here** on an assistant
reply to try another approach.

Up to three conversations can run at once. In **Queue**, edit or remove a
waiting message. **Send now** stops the current reply and moves the selected
message to the front.

**Automatic titles** and **Automatic summaries** are on by default in
**Preferences**. Both can send additional requests to the model. Ferrix can
summarize earlier messages when estimated context use reaches 80% before a
send. `/compact` immediately requests a summary from the selected model.
Click the context indicator to review usage and the current summary. Summarizing keeps the
full local history. Check important details before relying on the summary.

## Choose what to share

Type `@` to choose available context, or use an action such as **Analyze key
with AI** or **Explain result with AI**. These actions prepare a draft. Review
the text and remove sensitive attachments before sending. Both modes can see
the snapshot you include. Adding a reference grants no live Redis access.

Choose a vision-capable model for images. Attach up to eight files
per message, at most 5 MiB each and 10 MiB combined. Use PNG, JPEG, WebP or GIF
for images and UTF-8 for text such as JSON, CSV, logs and Redis command files.

Treat attachments, Key values, tool results and model suggestions as untrusted.
Review images yourself. Text redaction can miss sensitive values, especially in
free-form logs. Add redaction rules for sensitive fields and Keys in settings.
For example, `user:*:secret` matches Keys such as `user:42:secret`. Never paste
credentials into messages, templates or instructions.

When changing providers, review any request to share earlier messages or a
summary with the new provider, including in **Ask**. If you decline during a
chat, Ferrix sends only the current request and omits earlier messages and the
summary. A title or summary request that depends on withheld history stops.

## Work with Redis in Ask and Agent modes

Ask can use authorized reads to answer questions such as “Which keys use the
most memory?” It skips disconnected targets.
Ask blocks writes, deletions and commands with unknown effects. Switch to Agent
to request changes. Changing modes clears existing read grants.

Both modes can chat without a selected connection. With a tool-capable model,
try “Which Redis connections are online?” or “Switch to Orders DB 3 and check
its memory usage.” Ask and Agent can select an online connection automatically
and continue the same request. Ask stays read-only. If you omit
the DB, it uses the connection’s current DB at the start of the turn. A switch
replaces **all** targets in this chat and clears their read grants. Check the
new target on the read access card before allowing a Redis operation.

New conversations can start with the active Redis connection and database.
Click the connection name or **Connections and databases** above the message
box to open the picker. Search live connections, enter a DB number and click
**Add**. You can add several targets or remove them without leaving the chat.
Cluster connections use DB 0. Switching Workspaces does not retarget the
conversation. Both modes use isolated Redis connections and leave the Workspace
and [Console](CLI.md) database selections alone.

<img src="imgs/ai-targets.png" width="320" alt="Choosing a live connection and database in Ask mode">

The model uses aliases such as `target-1` to route commands for the current
run. Calling `list_sessions` shares the display names of **all connections
online at the start of the turn** with the provider, even before you grant
read access. Only selected targets include DB numbers and command aliases.
Check the connection and database on each approval card. Denying
a Redis read cannot recall information already shared.

| Request | What to check |
| --- | --- |
| Read access | Confirm the provider, connection and database. Allow for this turn or this conversation, or deny. A grant can expose Key names, values and server data to the provider. |
| Known write | Check the exact command, target, arguments, proposed changes and expiry. Each write needs its own approval. |
| Unknown command | Ferrix may be unable to identify all affected Keys or predict the effect on data and expiry. Deny unless you understand the risk of modification or deletion. Each invocation needs separate risk approval. It cannot be approved in bulk or remembered. |
| Blocked command | Ferrix refuses known dangerous commands even if you ask it to proceed. Examples include `FLUSHALL`, `FLUSHDB`, `SHUTDOWN`, `CONFIG SET`, `ACL SETUSER`, `MODULE`, `REPLICAOF`, `DEBUG`, `KEYS` and Lua or Function execution. |

Use the approval controls in the panel. Typing “yes” cannot authorize a tool.
Read permission is scoped to the conversation, provider, connection and
database. Use **Revoke access** in **Connections and databases** when
finished. Disconnecting a target cancels requests that include it. Chats without
Redis tools can continue. After restarting Ferrix, bind saved targets again.
Branches keep target choices but require fresh authorization. Neither mode has
a shell, arbitrary network tool or MCP integration.

When a provider supplies reasoning summaries, each summary appears where it
arrived in the reply. Select **Reasoning summary** to expand that section.
Older replies without position data show one summary at the top.

Tool calls appear between the passages of a reply in the order they start.
Consecutive calls share a list that collapses when the last call finishes.
Select **Tools** to reopen it. Select a tool name to show its
command, preview and result. Each tool’s details start collapsed and keep their
state when the list closes. Approval cards always show the command.

<img src="imgs/ai-tool-results.png" width="388" alt="A reply with reasoning summaries and completed tool calls in execution order">

Ferrix offers the following tools when the selected model supports tool calls.
Redis operations become available once a live database is selected. Only
Redis commands require a target alias as input.

| Tool | What it does |
| --- | --- |
| `list_sessions` | List online connections and their aliases. Selected databases include a target alias and read access status. Listing runs no Redis commands. |
| `request_agent_mode` | In Ask, request a switch to Agent. Accept to continue the task with fresh permissions. Decline to stay in Ask for this turn. |
| `switch_connection` | Ask or Agent selects an online connection and DB for this chat. The Workspace and Console stay unchanged. Selection grants no Redis access. |
| `redis_server_info` | Read server status or a specific `INFO` section. |
| `redis_scan_keys` | Search a bounded page of Key names with an optional glob pattern and cursor. |
| `redis_inspect_key` | Check a Key’s type, expiry, length and estimated memory without fetching its value. |
| `redis_memory_analysis` | Inspect server memory and fragmentation, or estimate the bytes used by one Key. |
| `redis_big_keys` | Rank the largest Keys in a scan sample by estimated memory. The default is ten results. |
| `redis_slowlog` | Inspect recent slow commands and durations. Arguments and client details are omitted. |
| `redis_read` | Run one known read-only command, for example `HGETALL` or `ZRANGE`. |
| `redis_write` | Agent only. Propose one write or unknown command for approval. |

When the model requests independent reads together, Ferrix runs up to four at
once. Each result appears as it finishes. Writes run one at a time, after all
preceding reads finish and before later reads start.

When a tool fails, the model receives a description of the failure and can
correct its request or choose another permitted tool within the same budget.
If validation fails, no calls in the batch run. If an operation fails during
execution, Ferrix keeps completed results, waits for active reads and skips
calls that have yet to start. Each new write still needs separate approval.
If you deny Redis access or decline a proposed command, Ferrix tells the model
that the command did not run. The model can still answer. For the rest of
that turn, denying access blocks Redis operations on that database. Declining
a write blocks further writes there but leaves authorized reads available.
Stopping the request or losing track of a write’s outcome ends the run.

Check sampling and truncation indicators before drawing conclusions. A scan
can omit Keys. Samples include up to 4 KiB for a string, 50 collection entries
or 20 Stream entries. Binary values may be omitted. The default budget allows
20 tool calls, 32 KiB of results and three minutes per turn, with a 10-second
timeout per tool and a SCAN count of 100. Review progress before continuing
with a fresh budget.

Write previews expire after three minutes. If a watched Key changes after
preview, check the new state before approving another attempt. Stopping a
request cannot undo a write. If the outcome is unknown, inspect the target
in the Workspace before trying again. Ferrix does not replay the write.

Requesting execution from a code block in Agent mode requires one unambiguous
single-line command, one target and explicit approval, even for a read.
Inserting a command into the Console leaves it in the input for you to edit.
Commands you run there follow the [CLI rules](CLI.md#commands-and-connection-state)
outside Agent approval.

## What Ferrix saves

- **Regular conversations** are stored in **plaintext** in
  `${dataDir}/app.sqlite3`. Drafts, messages, attachments, summaries and tool
  output may contain business data. Anyone with access to the database or a
  backup can read them even when KeePass is locked.
- **Temporary conversations** stay in memory. Choose **Chat options → New
  temporary chat** before entering sensitive data. These conversations are
  excluded from saved history and usage statistics. The provider still
  receives requests and may retain or bill for them.
- **Conversation exports** are separate files. Use `/export` to choose Markdown
  or JSON above the input. Markdown includes message text, attachment names and tool details.
  JSON can also contain drafts and attachment contents. Exporting a temporary
  chat writes a copy to disk.
- **History** can be cleared. Submitting `/clear` immediately removes the
  current chat's messages, draft, queue and target bindings. Tab completes
  the command without running it. **Chat options → Clear chat** asks for
  confirmation. The new chat keeps the model,
  instructions and parameters and starts in Ask. Open **Chat history** to
  delete one conversation. Confirming **Clear all history** stops active tasks
  and removes every chat, including pinned and temporary chats, even when a
  search filter is active.
  Under **Preferences**, a retention of zero keeps history indefinitely.
  A shorter retention can delete older conversations, including pinned ones,
  based on their last update. Deleting a provider leaves history intact.
  Usage statistics have a separate reset. Ferrix has no independent
  audit log. Clearing local history cannot erase backups or provider records.
- **Provider secrets** use the shared [credential vault](CREDENTIALS.md#ai-provider-credentials).
  Configuration exports exclude credentials, vault references, conversation
  history and grants. Review instructions and templates before sharing an
  export. Imports create disabled providers with new IDs and can change
  preferences and instructions. Local history retention stays unchanged.
