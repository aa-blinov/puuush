# puuush server

Receives files from the [puuush](../README.md) client and hands out links to them.

Without it a screenshot goes off to somebody else's host: catbox, litterbox,
x0.at, uguu or pomf2. The links there depend on other people's services and lie
on other people's hardware. Your own server gives the same thing plus control:
the links live until the end of the storage term (30 days by default), the
files lie on your own VPS, the address is known to you.

The serving is done by Caddy, not by this process. The receiving is here, the
ledger is here, the serving is the `file_server` in the shared config. Every
project on this machine is built that way, and an extra Node in the hot path
would only slow it down.

## API

| Method | Path | Key | What it does |
|---|---|---|---|
| `POST` | `/v1/uploads` | write | accept a file, return `{id, name, url, size, mime, sha256, created}` |
| `GET` | `/v1/uploads/{id}` | write | the metadata without the body |
| `DELETE` | `/v1/uploads/{id}` | write | delete the file from the disk |
| `GET` | `/v1/info` | write | how many files and bytes lie there, plus the limits |
| `GET` | `/v1/health` | none | liveness, for monitoring |
| `GET` | `/f/{id}/{file}` | none | the file itself, served by Caddy |

The files `.html`, `.htm`, `.xhtml`, `.svg`, `.js` and `.mjs` are stored with
the `.txt` extension and the `text/plain` type: Caddy serves them from the same
origin, and an executable page on the server domain would be a hole.

The key goes in a header:

```
Authorization: Bearer <write_key>
```

This is not decoration. A key in the URL lands in the Caddy access log in
plain text on every upload. On this machine such a problem was wrestled with
together with the `minimax-alisa` block, there the secret had to be cut out of
the log with a filter. Here there is none by design.

### The file access is public, the protection is in the unguessability

A link looks like this: `/f/54d8bc70c02436520b96dfca/ui-settings-0c1d65.png`.
The `id` is 12 random bytes, 96 bits of entropy. Brute force is impossible.
Therefore the send key for viewing is not needed either: a person gets the
link in a chat and opens it anywhere without headers.

The private mode with a separate `read_key` and a check through `forward_auth`
is not made here. For screenshots it is superfluous.

### Limits

In the config: `max_bytes` for one file, `max_video_bytes` for a screen
recording, `max_total_bytes` and `max_files` for the whole storage,
`keep_days` for the age. On an overflow the sweeper removes the oldest, the
fresh screenshots survive the old logs.

The default caps are calculated for recordings of meetings: `max_video_bytes`
4 GB, `max_total_bytes` 20 GB. An hour of screen recording with sound takes
about a gigabyte, and the former 64 MB per file and 2 GB for the whole storage
would cut off the very first long meeting. If there are many recordings, raise
`max_total_bytes` and `keep_days` to the size of the disk.

A file bigger than 8 MB is accepted as a stream: it is written to the disk as
it arrives, and not collected in memory as a whole. Therefore a recording of a
meeting does not need as much RAM as it weighs itself.

## Storage

```
/srv/media/<24 hex characters>/<file>
/srv/media/<24 hex characters>/meta.json
```

No database and no sharding into subdirectories. The limit of 5000 files is
chewed up by ext4 without trouble, and `handle_path /f/*` in Caddy gets along
without a single regular expression in the config that serves six more
projects. The metadata lies next to the file: there is nothing to lose and
nothing to back up.

The file name is brought to Latin. A Russian name is percent-encoded, and part
of the chats and the uploaders cut such a URL short. Cyrillic collapses into
`file-<hash tail>.png`, so that two different files with the same Russian name
do not merge into one.

The temporary file is written into the target directory, and not into a shared
`tmp`. `rename` is atomic only inside one device. If a write breaks off, the
scrap and the empty directory are removed right away, and do not wait for the
sweep.

## Deployment in Docker

You need Docker with compose, a domain and HTTPS. Everything is done in the
`server/` directory:

```bash
cd server
cp config.example.json config.json
chmod 600 config.json
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# paste the string into write_key, put your own https address into public_base
mkdir -p media && sudo chown 1000:1000 media
docker compose up -d --build
docker compose logs -f
```

The `config.json` with the key does not get into git, it is already in
`.gitignore`. The rights 600 leave it readable only by the owner. It does not
get into the image either: `.dockerignore` lets only `index.js` in.

The `media` directory must be writable for uid 1000. Inside the container the
server runs as the user `node`, and that is exactly uid 1000. If the directory
was created as root, the uploads get a 500, and the log will say
`internal server error`.

Port 8099 is published only on `127.0.0.1`, it is put out by the reverse proxy
with HTTPS. An example for Caddy on the same host:

```
media.example.com {
    handle /v1/* {
    	reverse_proxy 127.0.0.1:8099
    }
    handle_path /f/* {
    	root * /home/you/puuush/server/media
    	file_server
    }
}
```

`/v1/*` goes through `handle` without cutting the prefix: the server routes by
the full path. `handle_path` for `/f/*` cuts the `/f`, therefore
`/f/<id>/<file>` lies on `media/<id>/<file>`. In `root` put the absolute path
to `media`.

If Caddy is also in a container, it cannot reach `127.0.0.1`. Then change the
publication of the port in `docker-compose.yml` and close it with the
firewall, as it is described in the section about ufw below.

In the puuush client choose the mode "auto" or "own server only", in "Own
server" put `https://media.example.com`, in "Write key" paste the `write_key`.
The "Check server" button compares the address and the key before the first
upload. The client does not accept an address without https, except for
localhost: a key over http would go in plain text.

Update: `git pull` and `docker compose up -d --build`. The config and `media`
lie on the host, the rebuild does not touch them. Stop: `docker compose down`,
the files stay in `media`.

### The limits of the Docker variant

The limit of the failed attempts with a key is counted by the address the
server sees. The trust in `X-Real-IP` is tied to the network `172.40.0.0/24`.
Another network of the proxy is set by `edge_prefix` in the config, for example
`"10.0.0."`. If the proxy is outside that network, all of its clients are
counted as one address.
The requests with the right key do not touch the limit, but there is no
per-client accounting here.

## Running through systemd

This is how the server runs on this host. For your own server Docker above is
more convenient.

```bash
sudo cp server/puuush-server.service /etc/systemd/system/
sudo systemctl enable --now puuush-server
sudo journalctl -u puuush-server -f
```

The config lies in `/srv/puuush-server/config.json` with the rights `600`. The
key is generated with one command:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The unit is started as `ubuntu`, listens on `0.0.0.0:8099` and is cut down
with `ProtectSystem=strict` with a single permitted write in `/srv/media`.

The port is open in ufw only for the edge network, the same as for
cast-agent:

```bash
sudo ufw allow in from 172.40.0.0/24 to any port 8099 proto tcp
```

8099 is closed from the internet. Caddy answers for HTTPS.

## Caddy

The block in `/home/ubuntu/infra/caddy/Caddyfile`, already applied:

```
media-trashbox.duckdns.org {
    handle /v1/* {
    	reverse_proxy host.docker.internal:8099 { import proxy_headers }
    }
    handle_path /f/* { root * /srv/media; file_server }
    handle            { root * /srv/media; file_server }
}
```

Three routes, each answers for its own. For `/v1/*` it is `handle`, and not
`handle_path`: the prefix cannot be cut, the server routes by the full path.
With `handle_path` the backend got `/health` instead of `/v1/health` and
answered 404 to everything, including the liveness.

The last `handle` with a flat `file_server` serves the links handed out before
the appearance of the API: they lie right in the root of `/srv/media`. It
cannot be removed, otherwise all the links from the old chats will give 404.

### How to edit this file so that nothing breaks

Edit it in place, without renaming. `open(path,'w')` in Python, `>>`, `tee` are
suitable. `sed -i`, `vim` and any editor that saves through a rename are not:
the container bind-mounts one inode, after a rename the mount stays on the old
file, `caddy reload` cheerfully writes "config is unchanged", and the site
keeps working on the old configuration.

```bash
docker exec edge-caddy caddy reload --config /etc/caddy/Caddyfile
# and be sure to check that the runtime really changed:
docker exec edge-caddy sh -c \
  'wget -qO /tmp/c.json http://127.0.0.1:2019/config/ && grep -c "8099" /tmp/c.json'
```

If it shows `0`, the mount is stale and only `docker restart edge-caddy`
helps.

One more reason not to believe `reload`: if you edit the config with `sed -i`
or with an editor that saves through a rename, the container will keep seeing
the old file. Edit it in place.

Before the edit make a copy:

```bash
sudo cp /home/ubuntu/infra/caddy/Caddyfile /home/ubuntu/infra/caddy/Caddyfile.bak.$(date +%s)
```

## Check

```bash
KEY=$(sudo python3 -c "import json;print(json.load(open('/srv/puuush-server/config.json'))['write_key'])")

# without the key it gives 401
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://media-trashbox.duckdns.org/v1/uploads -F "file=@s.png"

# with the key
curl -s -X POST https://media-trashbox.duckdns.org/v1/uploads \
  -H "Authorization: Bearer $KEY" -F "file=@s.png"
```

A bare body without multipart is accepted too, if you do not want to bother
with the form:

```bash
curl -X POST https://media-trashbox.duckdns.org/v1/uploads \
  -H "Authorization: Bearer $KEY" -H "X-Filename: screen.png" \
  --data-binary @screen.png
```

## On the client

In the puuush settings choose the mode `auto`, put in the address and the key.
The auto mode tries your own server first and quietly goes to the external
host if that one is unavailable or refused the key, so a screenshot does not
get lost because of a broken server.

The mode `own server only` is useful when a leak outwards is unacceptable:
there any failure is visible right away, and does not hide behind a fallback.
