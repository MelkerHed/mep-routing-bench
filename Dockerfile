# The cable design app as one container: the built web app and the API that serves it.
FROM node:22-slim AS web
WORKDIR /src/app/web
COPY app/web/package.json app/web/package-lock.json ./
RUN npm ci
COPY app/web ./
# The type check covers a unit test that reads the floor from the repo.
COPY benchmark_data/office_floor.json /src/benchmark_data/office_floor.json
RUN npm run build

FROM python:3.13-slim
WORKDIR /srv
COPY app/requirements.txt app/requirements.txt
RUN pip install --no-cache-dir -r app/requirements.txt
COPY app/__init__.py app/__init__.py
COPY app/api app/api
COPY baselines baselines
COPY bench bench
COPY benchmark_data benchmark_data
COPY --from=web /src/app/web/dist app/web/dist
# Solve the opening scenarios now, on the build machine: a small free instance cannot prove one in the time a visitor waits.
ENV SEED_FILE=/srv/seed.json MAX_SOLVES=2
RUN python -m app.api.seed
CMD ["sh", "-c", "python -m uvicorn app.api.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
