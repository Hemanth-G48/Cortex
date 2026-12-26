"""Academic risk router (P8-04). W-A stub: W-D fills it in.

- ``GET /api/kb/risk`` — returns a valid, empty ``RiskList`` until the
  assessment is built. It is an honest empty result, not sample data.

The dismiss and correct routes are not stubbed here: ``RiskItem`` has no valid
empty payload to return, so W-D adds them with real behaviour.
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import User
from app.schemas.intel import RiskList
from app.services.users import current_user

router = APIRouter(prefix="/api/kb", tags=["kb-risk"])


@router.get("/risk", response_model=RiskList)
def list_risk(
    current_user: User = Depends(current_user),
    db: Session = Depends(get_db),
) -> RiskList:
    # W-A stub: no assessment yet. W-D replaces this with deadline_risk.assess().
    return RiskList(items=[], total=0, as_of=datetime.now(timezone.utc).replace(tzinfo=None))
