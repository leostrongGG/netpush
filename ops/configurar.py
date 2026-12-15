"""Completa o .env do Compose sem substituir segredos de uma instalação existente."""
import ipaddress
import os
from pathlib import Path
import re
import secrets
import tempfile
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[1]
path = root / ".env"
marker = "# Gerado por ops/configurar.py"
if path.is_symlink() or not path.is_file():
    raise SystemExit("Use um arquivo .env regular.")
os.chmod(path, 0o600)
original = path.read_text()
values = {}
for line in original.splitlines():
    if line.strip() and not line.lstrip().startswith("#") and "=" in line:
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()

domain_pattern = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
if not re.fullmatch(domain_pattern, values.get("NETPUSH_HOST", "")):
    raise SystemExit("NETPUSH_HOST deve ser um domínio válido.")
url = urlsplit(values.get("URL_NTFY", ""))
host = url.hostname or ""
if not re.fullmatch(domain_pattern, host) or values["URL_NTFY"] != "https://" + host:
    raise SystemExit("Use URL_NTFY=https://ntfy.seudominio.com sem barra final.")
if host == values.get("NETPUSH_HOST") or host == urlsplit(values.get("TICKETZ_FRONTEND_URL", "")).hostname:
    raise SystemExit("Use um domínio exclusivo para o ntfy.")
for field in ("TICKETZ_EMAIL", "TICKETZ_PASSWORD", "SUPERADMIN_EMAIL", "SUPERADMIN_PASSWORD", "NETPUSH_HOST", "TICKETZ_FRONTEND_URL"):
    if values.get(field, "") in ("", "change-me"):
        raise SystemExit("Preencha " + field)
if not re.fullmatch(r"[a-zA-Z0-9_]{1,16}", values.get("ENV_TOPICO_PREFIXO", "netsapp")):
    raise SystemExit("ENV_TOPICO_PREFIXO aceita de 1 a 16 letras, números e sublinhados.")
hosts = values.get("NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS", "")
if hosts:
    for entry in hosts.split(","):
        ipaddress.ip_network(entry, strict=False)

fields = ["DB_PASSWORD", "POSTGRES_ADMIN_PASSWORD", "JWT_SECRET", "NTFY_ENCRYPTION_KEY",
          "NTFY_DB_PASSWORD", "PROVISION_KEY"]
if marker in original and any(not values.get(k) for k in fields):
    raise SystemExit("Segredo ausente em instalação existente. Restaure o .env do backup.")
derived = {"NTFY_HOST": host, "NETPUSH_DB": values.get("NETPUSH_DB", values.get("DB_NAME", "netpush_db"))}
if derived["NETPUSH_DB"] not in ("netpush", "netpush_db"):
    raise SystemExit("Banco não autorizado no pg_hba.conf do projeto.")
for field in fields:
    derived[field] = values.get(field) or secrets.token_hex(32)
lines = [line for line in original.splitlines()
         if not line.startswith(marker) and line.split("=")[0].strip() not in derived]
content = "\n".join(lines).rstrip() + "\n\n" + marker + " — guarde em backup privado\n"
content += "".join(f"{key}={value}\n" for key, value in derived.items())
with tempfile.NamedTemporaryFile("w", dir=root, delete=False) as temp:
    temp.write(content)
os.replace(temp.name, path)
print("Configuração preparada para", host)
