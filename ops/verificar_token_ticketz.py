"""Sonda de leitura do Ticketz. Exibe apenas status e metadados."""
import argparse
from getpass import getpass
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class WithoutRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("base_url", help="URL HTTPS do backend do Ticketz")
parser.add_argument("--ticket", type=int, action="append", default=[])
parser.add_argument("--company", type=int, help="Empresa selecionada pelo cabeçalho x-company-id")
parser.add_argument("--token-file", type=Path, help="Arquivo privado com o token")
args = parser.parse_args()
url = urlsplit(args.base_url)
if url.scheme != "https" or not url.hostname or url.username or url.password or url.query or url.fragment:
    parser.error("Use a URL HTTPS do backend, sem credenciais nem parâmetros.")
if any(ticket < 1 for ticket in args.ticket):
    parser.error("IDs de ticket devem ser positivos.")
if args.company is not None and args.company < 1:
    parser.error("O ID da empresa deve ser positivo.")
token = (args.token_file.read_text() if args.token_file else getpass("Token de configuração: ")).strip()
if not token or not token.isascii() or any(char.isspace() for char in token):
    parser.error("Token inválido.")

opener = build_opener(WithoutRedirect)
headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
if args.company is not None:
    headers["x-company-id"] = str(args.company)


def read(path, params):
    req = Request(args.base_url.rstrip("/") + path + "?" + urlencode(params), headers=headers)
    try:
        with opener.open(req, timeout=10) as response:
            data = json.loads(response.read(2 * 1024 * 1024))
            if not isinstance(data, dict):
                print(path, response.status, "formato inesperado")
                return None
            print(path, response.status)
            return data
    except HTTPError as error:
        print(path, error.code)
    except (URLError, TimeoutError, ValueError):
        print(path, "falha ao consultar JSON")
    return None


for status in ("pending", "open"):
    result = read("/tickets", {"status": status, "showAll": "true", "pageNumber": 1})
    if result:
        rows = result.get("tickets", [])
        companies = sorted({row["companyId"] for row in rows if isinstance(row.get("companyId"), int)})
        print(" ", status, "tickets na página", len(rows), "empresas visíveis", companies,
              "mais páginas", result.get("hasMore"))

for ticket in args.ticket:
    result = read(f"/messages/{ticket}", {"markAsRead": "false"})
    if result:
        print(" ", "empresa", (result.get("ticket") or {}).get("companyId"),
              "mensagens na página", len(result.get("messages", [])), "mais páginas", result.get("hasMore"))
