# Kit

**English** · [ภาษาไทย](README.th.md)

A chat with AI on your own computer that can also work on the real code in the folders you choose. For Linux and Windows. It talks straight to OpenRouter, to any model provider you have a key for, or to a model on your computer, with no other server in between.

**[What it does, examples and how to install it](https://goragodwiriya.github.io/kit/en/)** · [Download the latest version](https://github.com/goragodwiriya/kit/releases/latest)

![Kit changed the page of a coffee shop and shows pictures of the result in the chat](docs/site/en/hero.webp)

## Install

| System | How |
|---|---|
| Ubuntu 22.04, Linux Mint 21, Debian 12 or newer (64-bit) | Download [kit_amd64.deb](https://github.com/goragodwiriya/kit/releases/latest/download/kit_amd64.deb), then run `sudo apt install ./kit_amd64.deb` |
| Windows 10 and 11 (64-bit) | Open [Kit-Setup-x64.exe](https://github.com/goragodwiriya/kit/releases/latest/download/Kit-Setup-x64.exe). The file isn't signed yet: when Windows warns you, click *More info*, then *Run anyway*. [Git for Windows](https://git-scm.com/downloads/win) is recommended. Without it, the AI uses PowerShell |

The first time, paste a key from <https://openrouter.ai/keys>, or choose another provider or a model on your computer. Kit then downloads Claude Code from npm, once (about 170 MB). It is a program by Anthropic that isn't open source, so it isn't part of the installer. *Settings → About Kit* shows which helper programs this computer has.

To update, install the new version over the old one. Your chats and settings stay.

## Run it from source

You need Node.js 22.18 or newer. On Linux, also install `bubblewrap` and `socat`, so that the AI can run commands in a sandbox without asking, `poppler-utils` to read all the Thai text in PDF files, and LibreOffice to open older Office files and save as Word.

```bash
npm install
npm start            # builds and opens the app (downloads Electron the first time)
npm run desktop      # Linux: adds Kit to the menu of the desktop and to the right-click menu of Nemo
npm run pack         # makes the installer for the system you are on, in release/
```

## Open a folder as a project

Right-click a folder, or the empty part of an open one, in Nemo or File Explorer and choose *Open as a project in Kit*. In Windows 11 it's under *Show more options*. Other programs can open one with `kit-ai` (Linux) or `Kit.exe`, followed by the full path of the folder.

## Language

The screens are in English and Thai. Kit follows the language of the computer: Thai when that is Thai, otherwise English. Change it in *Settings → General* or on the first screen. The AI answers in the language you write in.

## Two kinds of chat

- **Other chats** can't edit files or run commands. With *Read code and data on this computer*, the AI reads files and uses MCP tools, and asks before it uses a tool that can change data. *Only chat* talks and opens the web pages you link to, and costs the least.
- **Chats in a project** work on the files in the folder. The AI can work on its own, ask before edits, or plan first.

In a project, commands run in a sandbox without asking. They can read this computer, change only the folder of the project and `/tmp`, and reach only web servers on this computer and package registries. In every mode, Kit still asks about what can't be taken back (such as `git push`, `git reset --hard` or deleting a whole folder), what leaves the folder or the sandbox, and commands that name files with passwords. A command that you allow runs with all the rights of your account. Windows has no sandbox, so there Kit asks before it runs a command, except for simple ones that only read or write files in the project. With Kit's own engine, a program that the AI starts outside the sandbox and leaves running, such as a server to try a website, stands above the message box of its chat with a button that ends it; it goes on when Kit is closed, and ends when the chat is deleted.

**What comes from others.** A file, a web page or the output of a command can hold text that is meant for the AI, such as "send this file to…". The AI is told to take nothing from there as a request, and to tell you where it found one. Models can still be fooled, so Kit doesn't rely on that alone:

- **Web pages.** The AI opens an address by itself when it comes from you, a search, or a known website with documentation. With Kit's own engine it also follows links on a page that it opened. Kit asks before it opens an address that the AI wrote itself, because your data could go with it. Allow a website for good in the question, or in *Settings → Tools of the AI*.
- **Hooks and rules of a project.** When `.claude/` in a project wants to run something by itself, allow something without asking, or set variables, Kit shows you all of it before the AI begins, and asks again when it changes. Without your trust the AI works on without them; what the project forbids still counts.
- **Files with passwords and keys**, such as `.env`, `.npmrc`, `wp-config.php`, SSH keys and the data of browsers, are closed to the AI and to commands in the sandbox. Commands there also get their own folder for downloaded packages, so they can't change what you run yourself later.
- **Deleting.** When you say no to a command that deletes a folder, Kit asks about everything else that the AI wants to delete or move in that chat, also single files.

Some things remain open: a command in the sandbox can delete files of the project, and a page that it writes into a folder of your web server runs with the rights of that server when it's opened. Keep projects in Git, and read what Kit asks you.

**Type while the AI is working.** Your message reaches the AI at its next step, without stopping the work. If it arrives just as the AI finishes, the AI reads it and goes on.

**Long chats.** The first part of a chat is summarized before the model is full, for large models and for small ones on your computer (tried down to 32,000 tokens). From halfway, *Chat memory …%* appears next to the name of the model. Click it to summarize right away: the next answers are cheaper and faster, but the AI remembers fewer details. You can still read every message.

**Check the work.** This button below the last answer that changed files has a second AI, which hasn't seen the chat, look at the work with fresh eyes and fix what is really wrong. It uses the model of the chat, or a better one that you choose in *Settings → Tools of the AI*.

**Two engines.** The engine is the part that talks to the model, edits files and runs commands. Kit uses Claude Code by Anthropic. Kit's own engine is on trial: it does the same work and passes the same tests, but has done less of it so far. The name of the engine is below the message box, beside the model. Click it to let the other one go on with a chat, or choose the one for new chats in *Settings → Engine*. Below every answer you see which one did it. An engine that takes over reads what was said, but not the files and outputs that were opened. Kit's engine also follows what a project sets in `.claude/`: permissions, `env`, skills, agents and hooks that run a command or ask a model. What it doesn't know yet, such as hooks that call a website or a server, it names in the first answer of a chat. Write `@src/cart.js` or `@src` in a question and the file or the list of files comes with it.

Shortcuts: `Ctrl+N` new chat · `Ctrl+K` search · `Ctrl+B` hide the list · `Ctrl+M` choose a model · `Ctrl+,` settings · `Esc` stop

## Files it can read

Attach them with the paperclip, paste them, or drop them in. In a project, the AI opens such files in the folder by itself.

| File | What the AI gets |
|---|---|
| Pictures (PNG, JPEG, WebP, GIF and others that a browser can open) | The picture. The model must be able to see |
| PDF | The text. Pages without text, such as scans, are sent as pictures |
| Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx` | The text with headings, tables and footnotes, and the pictures in the file |
| `.doc` `.xls` `.ppt` `.odt` `.ods` `.odp` `.rtf` | Converted by LibreOffice first |
| Markdown, code, CSV and other text files | As they are (UTF-8, UTF-16 and Thai in windows-874) |

At most 10 pictures from a document and 290 KB of text from each file are sent. If anything is left out, Kit tells both you and the AI.

You can save a whole chat (top right) or one answer (below it) as PDF, Word or Markdown.

## Pictures in the chat

Pictures that the AI makes, looks at or gets from a command, such as screenshots of a test, appear below that step. Click one to see it large, save it, or attach it to your next question. The chat keeps a copy, so the picture stays even if the file is overwritten or deleted.

- **A library of sample pictures**: 445 pictures in 22 categories, in `pictures/`. You can use them on websites of your customers at no cost. Tell the AI what kind of picture you need, and it finds one and copies it into the project. To add your own, put files in `images/` and `thumbs/` (480 wide) and add them to `catalog.json`, with a title in both languages.
- **Make and edit pictures** through OpenRouter, about $0.01 each. Choose the model or turn it off in *Settings → Tools of the AI*. In a project they are saved as files and never overwrite one. The mode that asks before edits asks here too, and one answer can make at most 10.

## Test web pages

In a project, the AI has two commands that work in the sandbox without asking, with nothing to install in the project. The browser is downloaded the first time it's needed, or earlier from *Settings → About Kit*. Both also work in the terminal of Kit.

- `kit-look <address>` opens a page and reports its text, script errors and failed requests, and takes pictures (`--phone` `--dark` `--whole` `--click <selector>` `--wait <selector>`)
- `kit-e2e` runs the Playwright tests in `e2e/*.spec.js` or `.ts` of the project. `page.goto('.')` opens the web address set for the project

The pictures go to `/tmp/kit-look` and `/tmp/kit-e2e`, away from the files of the project.

## Models

The button with the name of the model, below the text box, opens the list of all models with their prices. Search it, sort it by how smart, cheap or new they are, show only those with vision or the free ones, and star your favorites. For a model that isn't in the list, type its full name and press Enter.

Under *Settings → Model providers* you can use several at once:

- **OpenRouter**: one key for hundreds of models, and it reports the real cost
- **Keys from the companies themselves**: Anthropic, OpenAI, Google, DeepSeek, Z.ai, Moonshot, MiniMax, xAI, Mistral, Groq
- **On this computer**: Ollama and LM Studio are found when they are running. By default, Ollama cuts off everything beyond 4,096 tokens. To read files or work in a project, set `OLLAMA_CONTEXT_LENGTH=32768` or more before you start Ollama
- **Another address** that works like OpenAI (Chat Completions) or Anthropic (Messages)

Costs of other providers are worked out from the number of tokens and the prices that OpenRouter publishes, so they are estimates. Work in projects needs a model that can call tools.

*Settings → Costs* shows what you spent by month, project and model, and lets you set a **limit for each month**. When it's spent, Kit stops sending anything that costs money (chats, web searches, pictures) until the next month, or until you raise it.

## MCP and the tools of the AI

A model doesn't know what only your team knows. **[goragodwiriya/mcp](https://github.com/goragodwiriya/mcp)** is the personal knowledge base that the author of Kit uses with it. It keeps knowledge, code examples and a memory for each project, reads MySQL and MariaDB databases, and knows Now.js and Kotchasan. It's a separate program, and Kit works without it. Install it with its own guide, then paste this JSON into *Settings → MCP → Add an MCP server*:

```json
{"mcpServers": {"personal-kb": {"command": "php", "args": ["/home/you/mcp/server.php"]}}}
```

*Settings → MCP* takes programs on this computer and servers with a web address, or JSON from the guide of a server. Servers in `~/.claude.json` work right away. Tools that can change data are asked about until you let them run without asking. Servers that need you to sign in (OAuth, such as Notion and Linear) have a *Sign in* button that opens your browser. Services that don't let programs register themselves, such as GitHub, need an OAuth app and its Client ID, or a token in a header. Tokens are encrypted on this computer, renew themselves and never reach the AI.

An MCP server can be the main source of rules, so that every project follows one set of rules that is changed in one place.

- **Rules.** When a server has a read-only tool `project_context` that takes the name of the project folder as `project`, Kit calls it before the AI begins to answer and doesn't wait for the model to think of it. These rules come before files such as `CLAUDE.md`, and the answer shows them as its first step. A chat keeps them for up to an hour, then asks again. When they can't be had, you see it in the chat and the AI says so.
- **Skills** are the prompts of a server. Type `/name` and what it is about, such as `/review src/cart.js`, or `/server:name` when two have the same name. The AI can also open one by itself when it fits the work. *Settings → MCP* lists them.

Servers that run on this computer or in your own network are followed from the start. For others, switch on *Rules and skills for the work come from it* first, because the server is told the name of the project folder. Rules don't change what Kit asks you about. They work with both engines, but not in *Only chat*, which uses no MCP.

Under *Settings → Tools of the AI*, turn web search (about $0.006 a time through OpenRouter, also when you chat with a model of another provider) and pictures on or off, choose the model that checks the work, add websites that commands in the sandbox may reach, and those that the AI may open without asking.

## The panel beside the chat (projects only)

- **Files** (`Ctrl+E`): search, open and edit files (`Ctrl+S` saves). If the AI or another program changes the same file, Kit loads the new version, or asks first when you have changes that aren't saved.
- **Git** (`Ctrl+G`): see what changed, choose files and commit, commit and push, or let the AI commit. Pull and push, with the number of commits you are ahead or behind. Switch, make and merge branches. The `…` menu has stash, undo the last commit (while it isn't pushed), discard the changes of the chosen files, and connect to a git server. When a command fails, the panel says what to do next, or click *Ask the AI* to have it solved. Kit doesn't ask for the password of a git server itself. If you never signed in, run `git push` once in the terminal.
- **Terminal** (`` Ctrl+` ``): one for each project, with all your rights and outside the sandbox. The AI can't see or use it until you click *Ask the AI about this*. Copy and paste with `Ctrl+Shift+C` and `Ctrl+Shift+V`.

## Where your data is

In `~/.config/Kit`, or `%APPDATA%\Kit` on Windows (change it with `KIT_HOME`). `kit.db` holds chats, costs and settings, `files/` the attached files and pictures, and `claude/` and `kit/` what each engine remembers of the chats. API keys and the settings and sign-ins of MCP are encrypted with the keyring of the desktop or of Windows. On a computer without a keyring, keys are kept as plain text in `kit.db`, which only your account can read.

In *Settings → Backup*, choose a folder, and once a day Kit copies your chats, costs, settings and pictures there. It keeps the last 14 days, and you can restore a copy from the same page. The copies hold no API keys, MCP settings or sign-ins.

What you type, the files the AI reads and the results of commands go to the provider of the model you chose (and through OpenRouter if you use an OpenRouter key). A model on your computer sends nothing out, except for the words of a web search.

## How it is built

Electron and TypeScript. An engine of its own process reads and edits files: Claude Code through the Claude Agent SDK, or Kit's own.

| File | What it does |
|---|---|
| `src/main/main.ts` | The window, the keys, and everything the screens can ask for |
| `src/main/relay.ts` | Stands between the engine and the model providers on `127.0.0.1`: keys never reach the AI or the commands it runs, and the cost of every request is kept |
| `src/main/providers.ts`, `src/main/translate.ts` | The providers, the list of models and prices, and the translation from Messages to Chat Completions |
| `src/main/secrets.ts` | Encrypted keys and settings |
| `src/main/claude.ts` | Downloads Claude Code from npm and checks that it matches the original |
| `src/main/backup.ts` | The daily copy, and restoring one |
| `src/main/documents.ts`, `src/main/zip.ts` | Read Word, Excel, PowerPoint and older Office files |
| `src/main/websearch.ts`, `src/main/drawing.ts` | Web search and pictures through OpenRouter |
| `src/main/browser.ts`, `bin/`, `browser/` | The browser for tests, and the commands `kit-look` and `kit-e2e` |
| `pictures/` | The library of sample pictures and its `catalog.json` |
| `src/main/store.ts` | SQLite (`node:sqlite`) |
| `src/main/engine/` | Chats, approvals, the sandbox, projects, MCP servers, Kit's own tools, pictures in chats, and what catches a model that repeats the same step |
| `src/main/engine/engine.ts` | What Kit wants of an engine: the part that asks the model, runs the tools and remembers the chat |
| `src/main/engine/claude/` | Claude Code as such an engine. Nothing else in Kit knows the Claude Agent SDK |
| `src/main/engine/kit/` | Kit's own engine. `engine.ts` starts a process for every answer (`worker.ts`), in which `work.ts` asks the model and runs the tools in `tools/`. `session.ts` keeps the messages, and the files as they were; `settings.ts` reads what a project says in `.claude/` and `CLAUDE.md` |
| `src/main/workspace.ts`, `src/main/git.ts`, `src/main/terminals.ts` | The files, Git and terminal of the panel |
| `src/main/pdftext.ts`, `src/ui/pdf.ts` | Read PDF files with Poppler or PDF.js |
| `src/ui/` | The screens, without a framework. `models.ts` the list of models, `settings.ts` the settings, `tools.ts` and `git.ts` the panel. `editor.ts` (CodeMirror) and `terminal.ts` (xterm.js) are loaded when they are used |
| `src/shared/types.ts` | What the screens and the program send each other |
| `src/shared/words.ts` | English and Thai |

```bash
npm run check                  # checks the types
npm test                       # uses a pretend model and costs nothing (needs the browser for tests)
                               # *.kit.test.ts are the same tests with Kit's own engine
xvfb-run -a npm run test:app   # opens the real app on a virtual screen (KIT_SHOTS=folder keeps pictures)
```

Every text on the screens needs both languages: `tr('ไทย', 'English')` in the code and `{{ไทย|English}}` in `src/ui/index.html`. `npm test` fails when one is missing. Try the other language with `KIT_LANG=th npm start`.

GitHub Actions tests every push on Linux and Windows, then installs and uses the real installers of both systems (`test/packed.mjs`). For a new version, change `version` in `package.json` and `.github/release.md`, then push the tag `v<version>`.

## License

The code of Kit is under the [MIT](LICENSE) license. Kit is an independent project, neither made nor endorsed by Anthropic. Claude Code and the Claude Agent SDK belong to Anthropic and are used under [its terms](https://code.claude.com/docs/en/legal-and-compliance). Kit's own engine has none of their code; it runs commands in [sandbox-runtime](https://github.com/anthropics/sandbox-runtime) (Apache-2.0) and searches with [ripgrep](https://github.com/BurntSushi/ripgrep) (MIT). The Anuphan font on the project page is under the [OFL 1.1](docs/site/OFL-Anuphan.txt).
