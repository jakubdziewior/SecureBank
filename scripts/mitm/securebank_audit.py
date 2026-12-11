import json
import os
import re
import time
from collections import Counter

from mitmproxy import ctx, http, tls

TARGET_SUFFIX = "supabase.co"

SECRET_PATTERNS = {
    "jwt": re.compile(r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
    "refresh_token": re.compile(r'"refresh_token"\s*:\s*"[^"]+"'),
    "password": re.compile(r'"(password|p_password)"\s*:\s*"[^"]+"'),
    "pin": re.compile(r'"(pin|p_pin|new_pin|current_pin)"\s*:\s*"\d{4,8}"'),
    "account_number": re.compile(r"\b(?:PL\s?)?\d{2}(?:\s?\d{4}){6}\b"),
    "transfer_amount": re.compile(r'"(p_amount|amount)"\s*:\s*[\d.]+'),
}


def _matches(text):
    return sorted(name for name, pattern in SECRET_PATTERNS.items() if pattern.search(text or ""))


class SecureBankAudit:
    def __init__(self):
        self.log_path = os.environ.get("SECUREBANK_MITM_LOG", "mitm-audit.jsonl")
        self.counters = Counter()
        self.findings = Counter()
        self.rejected_hosts = Counter()
        self.decrypted_hosts = Counter()

    def _write(self, record):
        record["time"] = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(self.log_path, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")

    def running(self):
        ctx.log.warn(f"[securebank] zapis do {os.path.abspath(self.log_path)}")
        self._write({"event": "start", "log": os.path.abspath(self.log_path)})

    def tls_failed_client(self, data: tls.TlsData):
        sni = data.context.client.sni or str(data.context.server.address)
        error = data.conn.error or ""
        self.counters["tls_failed_client"] += 1
        self.rejected_hosts[sni] += 1
        target = sni.endswith(TARGET_SUFFIX)
        self._write({"event": "tls_failed_client", "sni": sni, "target": target, "error": error})
        tag = "CEL" if target else "inny"
        ctx.log.warn(f"[securebank] KLIENT ODRZUCIL TLS ({tag}): {sni} :: {error}")

    def tls_established_client(self, data: tls.TlsData):
        sni = data.context.client.sni or ""
        self.counters["tls_established_client"] += 1
        self._write({"event": "tls_established_client", "sni": sni, "target": sni.endswith(TARGET_SUFFIX)})

    def response(self, flow: http.HTTPFlow):
        host = flow.request.pretty_host
        target = host.endswith(TARGET_SUFFIX)
        request_text = flow.request.get_text(strict=False) or ""
        response_text = flow.response.get_text(strict=False) if flow.response else ""
        header_text = "\n".join(f"{k}: {v}" for k, v in flow.request.headers.items())
        found = sorted(set(_matches(request_text) + _matches(response_text) + _matches(header_text)))
        cleartext = flow.request.scheme == "http"
        self.counters["decrypted_flows"] += 1
        if cleartext:
            self.counters["cleartext_flows"] += 1
        self.decrypted_hosts[host] += 1
        for name in found:
            self.findings[f"{host}:{name}"] += 1
        self._write({
            "event": "decrypted_flow",
            "target": target,
            "scheme": flow.request.scheme,
            "cleartext": cleartext,
            "method": flow.request.method,
            "host": host,
            "path": flow.request.path.split("?")[0],
            "status": flow.response.status_code if flow.response else None,
            "secrets_visible": found,
        })
        tag = "CEL" if target else "inny"
        secrets = ", ".join(found) if found else "brak"
        if cleartext:
            tag += ", HTTP BEZ TLS"
        ctx.log.warn(f"[securebank] ODSZYFROWANO ({tag}) {flow.request.method} {host}{flow.request.path.split('?')[0]} -> sekrety: {secrets}")

    def done(self):
        summary = {
            "event": "summary",
            "counters": dict(self.counters),
            "rejected_hosts": dict(self.rejected_hosts),
            "decrypted_hosts": dict(self.decrypted_hosts),
            "secrets_by_host": dict(self.findings),
            "target_decrypted": sum(v for k, v in self.decrypted_hosts.items() if k.endswith(TARGET_SUFFIX)),
            "cleartext_flows": self.counters["cleartext_flows"],
            "target_rejected": sum(v for k, v in self.rejected_hosts.items() if k.endswith(TARGET_SUFFIX)),
        }
        self._write(summary)
        ctx.log.warn("[securebank] PODSUMOWANIE " + json.dumps(summary, ensure_ascii=False))


addons = [SecureBankAudit()]
