# Devin Workflow Mini — plann → plann2 → review-gate → handoff

Минимальный рабочий набор: план → редтим+волны → ревью → закрытие сессии.

## Состав

```
skills/plann          обсуждение → implementation spec (.ai/plans/*.md)
skills/plann2         редтим плана + bounded waves через run_subagent
skills/review-gate    независимое ревью чекпоинтов/финала + spec-gate протокол
skills/handoff        /handoff — .ai/STATE.md + SESSION_LOG.md (python, self-contained)
agents/               4 профиля: worker, worker-strong, reviewer, reviewer-flash
templates/ai/         STATE.md + SESSION_LOG.md для `handoff init`
tools/local-bin/      обёртка handoff → ~/.local/bin/handoff
```

`spec-gate` — не отдельный скилл, это секция внутри `review-gate`
("Pre-implementation spec review"): два независимых read-only ревьюера
(`reviewer` swe + `reviewer-flash` swe-2-flash), минимум два успешных `ready`.

## Установка

```bash
./install.sh
# skills → ~/.config/devin/skills/, agents → ~/.config/devin/agents/
# templates/ai/* → ~/.ai/templates/ (нужно для handoff init)
# tools/local-bin/handoff → ~/.local/bin/handoff (если каталог есть)
```

## Зависимости

Нет обязательных. `plann2`/`review-gate` работают через `run_subagent` +
профили из `agents/` — без них скиллы не запускают воркеров.

Опционально: `advisor`-скилл (plann2 роутит load-bearing вопросы на `m-glm`) —
без него plann2 просто не делает этот эскалейт. `bd` — только если хочешь
`bd remember` память; handoff работает и без него.
