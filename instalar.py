#!/usr/bin/env python3
"""Configura e sobe o Netpush em uma VPS com Ticketz e proxy Docker."""

import argparse
from getpass import getpass
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent
ENV = ROOT / ".env"


def command(*args, capture=False):
    return subprocess.run(args, shell=False, cwd=ROOT, text=True, check=True, capture_output=capture)


def ask(label, valid, default=None):
    while True:
        suffix = f" [{default}]" if default is not None else ""
        value = input(f"{label}{suffix}: ").strip()
        if not value and default is not None:
            value = default
        if valid(value):
            return value
        print("Valor inválido. Confira e tente novamente.")


def domain(value):
    labels = value.split(".")
    return (len(value) <= 253 and len(labels) > 1 and labels[-1].isalpha()
            and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels))


def url_origin(value, schemes):
    try:
        url = urlsplit(value)
        return (bool(re.fullmatch(r"https?://[a-zA-Z0-9._-]+(?::[0-9]{1,5})?/?", value))
                and url.scheme in schemes and bool(url.hostname) and not url.username and not url.password
                and (domain(url.hostname) if url.scheme == "https" else
                     bool(re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,62}", url.hostname)))
                and not url.query and not url.fragment and not url.path.rstrip("/")
                and not any(char.isspace() for char in value) and (url.port is None or url.port > 0))
    except ValueError:
        return False


def dns_notice(host):
    try:
        socket.getaddrinfo(host, None)
    except socket.gaierror:
        print(f"{host} ainda não resolve no DNS desta VPS. Configure o registro para o proxy emitir o HTTPS.")


def email(value):
    return len(value) <= 254 and bool(re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value))


def password(label, minimum, confirm=False):
    while True:
        value = getpass(f"{label}: ")
        if not minimum <= len(value) <= 256 or not value.strip() or value == "change-me":
            print(f"Informe uma senha de {minimum} a 256 caracteres.")
        elif not confirm or value == getpass("Confirme a senha: "):
            return value
        else:
            print("As senhas não coincidem.")


def list_networks():
    result = command("docker", "network", "ls", "--format", "{{.Name}}", capture=True)
    return result.stdout.splitlines()


def choose_network(label, networks, suffix, conventional_name):
    matches = [name for name in networks if name.endswith(suffix)]
    default = conventional_name if conventional_name in networks else matches[0] if len(matches) == 1 else None
    return ask(label, lambda value: value in networks, default)


def valid_exemptions(value):
    try:
        for address in filter(None, value.split(",")):
            ipaddress.ip_network(address, strict=False)
        return not value or all(value.split(","))
    except ValueError:
        return False


def quote_env(value):
    # Aspas duplas escapam barras e aspas. $$ preserva o dólar no container.
    return json.dumps(value.replace("$", "$$"), ensure_ascii=False)


def collect(networks):
    print("Redes Docker disponíveis:", ", ".join(networks))
    ticketz_network = choose_network("Rede do backend Ticketz", networks, "_ticketz", "ticketz-docker-acme_ticketz")
    proxy_network = choose_network("Rede do proxy HTTPS", networks, "_nginx-proxy", "ticketz-docker-acme_nginx-proxy")
    ticketz_backend = ask("URL interna do backend Ticketz", lambda value: url_origin(value, ("http", "https")),
                          "http://backend:3000").rstrip("/")
    ticketz_frontend = ask("URL HTTPS pública do Ticketz", lambda value: url_origin(value, ("https",))).rstrip("/")
    ticketz_host = urlsplit(ticketz_frontend).hostname
    panel_host = ask("Domínio do painel Netpush", lambda value: domain(value) and value != ticketz_host)
    ntfy_host = ask("Domínio do ntfy", lambda value: domain(value) and value not in (panel_host, ticketz_host))
    for host in (panel_host, ntfy_host):
        dns_notice(host)
    superadmin = ask("E-mail do superadmin Netpush", email)
    superadmin_password = password("Senha do superadmin Netpush", 12, confirm=True)
    ticketz_user = ask("E-mail do administrador dedicado netpush no Ticketz", email)
    ticketz_password = password("Senha dessa conta no Ticketz", 1)
    while ticketz_password == superadmin_password:
        print("Use senhas diferentes no Netpush e no Ticketz.")
        ticketz_password = password("Senha da conta netpush no Ticketz", 1)
    prefix = ask("Prefixo dos tópicos", lambda value: bool(re.fullmatch(r"[a-zA-Z0-9_]{1,16}", value)), "netsapp")
    exempt = ask("IPs ou CIDRs isentos no ntfy, separados por vírgula", valid_exemptions, "")
    values = {
        "NETPUSH_HOST": panel_host,
        "SUPERADMIN_EMAIL": quote_env(superadmin),
        "SUPERADMIN_PASSWORD": quote_env(superadmin_password),
        "TICKETZ_FRONTEND_URL": ticketz_frontend,
        "TICKETZ_EMAIL": quote_env(ticketz_user),
        "TICKETZ_PASSWORD": quote_env(ticketz_password),
        "URL_NTFY": "https://" + ntfy_host,
        "NTFY_PRIORITY": "4",
        "ENV_TOPICO_PREFIXO": prefix,
        "NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS": exempt
    }
    for field, value, default in (
        ("NETPUSH_TICKETZ_NETWORK", ticketz_network, "ticketz-docker-acme_ticketz"),
        ("NETPUSH_PROXY_NETWORK", proxy_network, "ticketz-docker-acme_nginx-proxy"),
        ("TICKETZ_URL", ticketz_backend, "http://backend:3000")
    ):
        if value != default:
            values[field] = quote_env(value)
    return values, panel_host, ntfy_host


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apenas-configurar", action="store_true",
                        help="prepara e valida o .env, sem iniciar ou reconstruir containers")
    args = parser.parse_args()
    if not shutil.which("docker"):
        raise SystemExit("Instale o Docker Engine e o plugin Docker Compose v2 antes de continuar.")
    command("docker", "compose", "version")
    networks = list_networks()
    panel_host = ntfy_host = None
    if ENV.is_symlink():
        raise SystemExit("Use um arquivo .env regular.")
    if ENV.exists():
        print("Usando o .env existente. Os segredos gerados serão reaproveitados.")
    else:
        if not sys.stdin.isatty():
            raise SystemExit("Execute o instalador em um terminal para informar as credenciais.")
        containers = command("docker", "ps", "-a", "--format", "{{.Names}}", capture=True).stdout.splitlines()
        volumes = command("docker", "volume", "ls", "--filter", "label=com.docker.compose.volume=netpush-pgdata",
                          "--format", "{{.Name}}", capture=True).stdout.splitlines()
        if "netpush-postgres" in containers or volumes:
            raise SystemExit("Já existe um PostgreSQL do Netpush nesta VPS. Restaure o .env correspondente antes de continuar.")
        values, panel_host, ntfy_host = collect(networks)
        with open(ENV, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as file:
            file.write("# Configuração local do Netpush\n")
            file.writelines(f"{key}={value}\n" for key, value in values.items())
    command(sys.executable, str(ROOT / "ops" / "configurar.py"))
    command("docker", "compose", "config", "--quiet")
    effective = command("docker", "compose", "config", "--format", "json", capture=True)
    compose = json.loads(effective.stdout)
    missing = [network["name"] for network in compose["networks"].values()
               if network.get("external") and network["name"] not in networks]
    if missing:
        raise SystemExit("Redes Docker ausentes: " + ", ".join(missing))
    if args.apenas_configurar:
        print(".env preparado. Execute python3 instalar.py para subir os serviços.")
        return
    # A instalação automática assume que um volume já existente foi migrado.
    command("docker", "compose", "up", "-d", "--build", "--wait", "--wait-timeout", "120")
    command("docker", "compose", "ps")
    probe = """
const {setTimeout: sleep} = require('node:timers/promises');
(async () => {
  let apiReady = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const res = await fetch('http://127.0.0.1:3333/api/health', {signal: AbortSignal.timeout(1500)});
      if (res.ok) {
        apiReady = true;
        if ((await res.json()).socket?.connected) {
          console.log('API Netpush ativa. Socket.IO conectado ao Ticketz.');
          return;
        }
      }
    } catch {}
    await sleep(1000);
  }
  if (!apiReady) {
    console.error('A API do Netpush não respondeu.');
    process.exitCode = 1;
  } else {
    console.log('API Netpush ativa. A conexão com o Ticketz ainda está pendente.');
  }
})();
"""
    command("docker", "compose", "exec", "-T", "netpush", "node", "-e", probe)
    panel_host = panel_host or compose["services"]["frontend"]["environment"]["VIRTUAL_HOST"]
    ntfy_host = ntfy_host or compose["services"]["ntfy"]["environment"]["VIRTUAL_HOST"]
    print(f"Painel: https://{panel_host}\nntfy: https://{ntfy_host}")
    print("O proxy pode levar alguns minutos para emitir os certificados HTTPS.")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(f"Falha ao executar {error.cmd[0]} (código {error.returncode}). Confira a saída acima.")
    except (KeyboardInterrupt, EOFError):
        raise SystemExit("Instalação interrompida.")
