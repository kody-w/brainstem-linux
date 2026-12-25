# Run the same relay on your own server, no Cloudflare account:  workerd serve local.capnp
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "relay", worker = (modules = [(name = "worker.js", esModule = embed "worker.js")], compatibilityDate = "2026-12-01"))],
  sockets = [(name = "http", address = "127.0.0.1:8787", http = (), service = "relay")]
);
