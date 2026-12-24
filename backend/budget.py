"""Advisory cost accounting for logged API calls; never gates inference."""
from decimal import Decimal
from pydantic import BaseModel, Field
from typing import Annotated

Rate = Annotated[float, Field(ge=0, le=100000, allow_inf_nan=False)]

class Price(BaseModel):
    input: Rate
    cached_input: Rate | None = None
    output: Rate

class BudgetSettings(BaseModel):
    monthly_budget: Rate = 30
    prices: dict[str, Price] = Field(default_factory=dict)

def estimate(usage: dict, price: Price | None):
    if price is None or not isinstance(usage, dict):
        return None
    i, o = usage.get("input_tokens"), usage.get("output_tokens")
    details = usage.get("input_tokens_details") or {}
    if not isinstance(details, dict):
        return None
    cached = details.get("cached_tokens", 0)
    if any(type(n) is not int or n < 0 for n in (i,o,cached)) or cached > i:
        return None
    if cached and price.cached_input is None:
        return None
    # Reasoning tokens are already included in output_tokens.
    return (Decimal(i-cached)*Decimal(str(price.input)) +
            Decimal(cached)*Decimal(str(price.cached_input or 0)) +
            Decimal(o)*Decimal(str(price.output)))/Decimal(1000000)

def summarize(events, settings: BudgetSettings, month: str):
    total=Decimal(0)
    unknown=0
    groups={}
    for e in events:
        cost=estimate(e["usage"],settings.prices.get(e["model"]))
        if cost is None:
            unknown+=1
        else:
            total+=cost
        key=(e["model"],e["task"])
        g=groups.setdefault(key,{"model":key[0],"task":key[1],"requests":0,"unpriced":0,"estimated_cost":Decimal(0)})
        g["requests"]+=1
        if cost is None:
            g["unpriced"]+=1
        else:
            g["estimated_cost"]+=cost
    for g in groups.values():
        g["estimated_cost"]=float(g["estimated_cost"])
    return {"month":month,"monthly_budget":settings.monthly_budget,"estimated_cost":float(total),
            "remaining":float(Decimal(str(settings.monthly_budget))-total) if not unknown else None,
            "requests":len(events),"unpriced":unknown,"breakdown":list(groups.values()),
            "prices":settings.model_dump()["prices"]}
