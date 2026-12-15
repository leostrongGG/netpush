# 🤝 Contribuindo — Netpush

Obrigado por considerar contribuir! Este projeto ajuda a melhorar as notificações push para o Ticketz.

## 📋 Como contribuir

1. **Fork** o repositório
2. Crie uma branch para sua feature: `git checkout -b feature/MinhaFeature`
3. Commit suas mudanças: `git commit -m 'Add: MinhaFeature'`
4. Push para a branch: `git push origin feature/MinhaFeature`
5. Abra um **Pull Request**

## 🧩 O que contribui

- **Backend**: lógica de Socket.IO, notificação pending/open, integração ntfy
- **Frontend**: painel web (React/Vite) para configuração por empresa
- **Docs**: README, tutoriais, exemplos de .env
- **Testes**: testes unitários e de integração
- **Bug fixes**: reconexão WS, fallback polling, etc.

## 🛠️ Setup de desenvolvimento

```bash
cd netpush
cp .env.example .env
npm install  # ou pnpm install
npm run dev  # roda backend em desenvolvimento
```

---

## 📄 Licença

MIT License — veja [LICENSE](LICENSE) para detalhes.
