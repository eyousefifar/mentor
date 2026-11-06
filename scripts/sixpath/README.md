# sixpath llama.cpp units

A human installs these on `sixpath@192.168.254.13`. Agents do not SSH.

1. Confirm `llama-server` is on the host. If it is not `/usr/local/bin/llama-server`, edit both unit files.
2. Copy the units into the user systemd directory:

```bash
mkdir -p ~/.config/systemd/user
cp llama-chat.service llama-embed.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now llama-chat.service llama-embed.service
```

3. Check `curl -s http://127.0.0.1:8080/v1/models` and `curl -s http://127.0.0.1:8081/v1/models`.
4. From the Mentor machine, a live smoke is `bun run eval:live`. The mock gate does not need this host.
