# Deploy

## Stack local padrao

Containers esperados:

- `fiscal-postgres`
- `fiscal-redis`
- `fiscal-gateway-api`
- `fiscal-worker`
- `fiscal-admin`

## Subida com Docker

```bash
docker compose up -d
```

## Regras operacionais

- PostgreSQL e Redis rodam em containers.
- A stack usa rede dedicada definida no `docker-compose.yml`.
- Os Dockerfiles da aplicacao ficam em `infra/docker/`.
- O ambiente deve ser iniciado com `.env` local preenchido e fora do Git.

## Antes de publicar

- confirme que `.env` esta ignorado
- confirme que `storage/` esta ignorado
- confirme que nao ha traces, screenshots, PDFs ou cookies no staging
