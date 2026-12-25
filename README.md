# Working Hours

An offline-first working-hours tracker for Android 8 or later. **[Download the latest release](https://github.com/javiercmh/working-hours/releases/latest)**.

Track shifts and breaks, calculate overtime, plan time off from your overtime ahead of time, mark entries transferred to a spreadsheet, get warnings for German working time limits (daily maximum, breaks, rest between days), and configure end-of-day reminders. Reminders need the Android app; in a browser preview they work only while the page is open.

## Install

On your phone, open the [latest release](https://github.com/javiercmh/working-hours/releases/latest), download the file ending in `.apk` and open it. Android may ask you to allow installs from your browser. Later versions install over it and keep your data.

### Use it inside App²

Working Hours also runs in [App²](https://github.com/javiercmh/appapp), which lets you inspect and change its code. Import `https://github.com/javiercmh/working-hours` there as a new subapp. It starts with empty shift records and default settings, and keeps its data separate from the standalone app.

## Browser preview

The app is plain HTML, CSS and JavaScript, with no build step.

Use Python 3, with no extra dependencies:

```sh
python3 dev_server.py
```

Open http://localhost:8888. The development server listens on localhost and writes to this checkout's `data/` files; use a disposable copy for experiments. Do not expose the development server to the Internet.

See [AGENTS.md](AGENTS.md) for app behavior and [PACKAGING.md](PACKAGING.md) for the App² runtime contract.

## License and origin

MIT; see [LICENSE](LICENSE). Extracted from `examples/working_hours/` in App². The icon was drawn for this app and is covered by the same licence.
