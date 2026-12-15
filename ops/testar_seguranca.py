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
for name in ["DB_PASSWORD", "POSTGRES_ADMIN_PASSWORD", "NTFY_ENCRYPTION_KEY", "PROVISION_KEY",
             "NTFY_DB_PASSWORD", "JWT_SECRET", "TICKETZ_PASSWORD", "SUPERADMIN_PASSWORD"]:
    env[name] = secrets.token_hex(32)
env.update(NETPUSH_DB="netpush_db", URL_NTFY="https://ntfy.example.test", NTFY_HOST="ntfy.example.test",
           NETPUSH_HOST="panel.example.test", TICKETZ_EMAIL="socket@example.test", TICKETZ_URL="http://backend:3000",
           TICKETZ_FRONTEND_URL="https://ticketz.example.test", SUPERADMIN_EMAIL="admin@example.test",
           ENV_TOPICO_PREFIXO="netsapp", NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS="")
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
