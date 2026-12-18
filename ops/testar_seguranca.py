"""Valida imagens já construídas em uma rede temporária sem acesso externo."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
project = "npcheck" + secrets.token_hex(6)
env = dict(os.environ)
# Verifica a prioridade padrão do Compose, independentemente do ambiente do operador.
env.pop("NTFY_PRIORITY", None)
for name in ["DB_PASSWORD", "POSTGRES_ADMIN_PASSWORD", "NTFY_ENCRYPTION_KEY", "PROVISION_KEY",
             "NTFY_DB_PASSWORD", "JWT_SECRET", "TICKETZ_PASSWORD", "SUPERADMIN_PASSWORD"]:
    env[name] = secrets.token_hex(32)
env.update(NETPUSH_DB="netpush_db", URL_NTFY="https://ntfy.example.test", NTFY_HOST="ntfy.example.test",
           NETPUSH_HOST="panel.example.test", TICKETZ_EMAIL="socket@example.test", TICKETZ_URL="http://backend:3000",
           TICKETZ_FRONTEND_URL="https://ticketz.example.test", SUPERADMIN_EMAIL="admin@example.test",
           ENV_TOPICO_PREFIXO="netsapp", NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS="",
           NTFY_UPSTREAM_BASE_URL="http://upstream:8080", NTFY_UPSTREAM_ACCESS_TOKEN="", NTFY_LOG_LEVEL="info")
base = ["docker", "compose", "--env-file", "/dev/null"]
config = json.loads(subprocess.check_output(base + ["-f", "docker-compose.yml", "config", "--format", "json"],
                                            cwd=root, env=env))
services = {}
for name in ("postgres", "ntfy", "provisioner", "netpush"):
    service = config["services"][name]
    for key in ("build", "ports", "container_name", "networks", "restart"):
        service.pop(key, None)
    for key in ("VIRTUAL_HOST", "LETSENCRYPT_HOST", "LETSENCRYPT_EMAIL", "VIRTUAL_PORT"):
        service["environment"].pop(key, None)
    if name in ("netpush", "provisioner"):
        service["image"] = config["name"] + "-" + name
    services[name] = service

pg = services["postgres"]
pg["volumes"] = [v for v in pg["volumes"] if v["type"] == "bind" and v["read_only"]]
pg["tmpfs"] = ["/var/lib/postgresql/data"]
pg["networks"] = {"default": {"aliases": ["netpush-postgres"]}}
# O teste inicia a API diretamente. Nenhuma conexão com Ticketz ou sessão real.
services["netpush"]["command"] = ["node", "-e", "setInterval(()=>{},60000)"]
# Simula o ntfy.sh na rede interna para inspecionar o POST real do ntfy.
# As credenciais e mensagens são fictícias e não saem da rede de teste.
upstream = """
let record = null;
require('node:http').createServer(async (req, res) => {
  if (req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk.toString();
    record = { path: req.url, headers: req.headers, body };
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(record));
}).listen(8080, '0.0.0.0');
"""
services["upstream"] = {
    "image": services["netpush"]["image"],
    "command": ["node", "-e", upstream],
    "read_only": True,
    "cap_drop": ["ALL"],
    "security_opt": ["no-new-privileges:true"],
    "healthcheck": {
        "test": ["CMD", "node", "-e", "fetch('http://127.0.0.1:8080/').then(r=>{if(!r.ok)process.exit(1)})"],
        "interval": "1s", "timeout": "3s", "retries": 10
    }
}
services["ntfy"]["depends_on"]["upstream"] = {"condition": "service_healthy"}
spec = {"services": services, "networks": {"default": {"internal": True}}}
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "compose.json"
    path.write_text(json.dumps(spec))
    cmd = base + ["-p", project, "-f", str(path)]
    try:
        subprocess.run(cmd + ["up", "--pull", "never", "-d", "--wait", "--wait-timeout", "90"], check=True)
        checks = (root / "ops" / "testar_seguranca.cjs").read_bytes()
        subprocess.run(cmd + ["exec", "-T", "netpush", "node", "-"], input=checks, check=True, timeout=100)
    finally:
        subprocess.run(cmd + ["down", "--timeout", "3"], check=True)
