"""add_ore_grade_blending

Revision ID: a4c8e2f19b3d
Revises: 9d529176e8cb
Create Date: 2026-12-25 21:08:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = "a4c8e2f19b3d"
down_revision: Union[str, None] = "9d529176e8cb"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("dump_sites", schema=None) as batch_op:
        batch_op.add_column(sa.Column("target_grade_min", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("target_grade_max", sa.Float(), nullable=True))

    with op.batch_alter_table("excavators", schema=None) as batch_op:
        batch_op.add_column(sa.Column("material_type", sa.String(length=20), nullable=False, server_default="ORE"))
        batch_op.add_column(sa.Column("ore_grade_pct", sa.Float(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("excavators", schema=None) as batch_op:
        batch_op.drop_column("ore_grade_pct")
        batch_op.drop_column("material_type")

    with op.batch_alter_table("dump_sites", schema=None) as batch_op:
        batch_op.drop_column("target_grade_max")
        batch_op.drop_column("target_grade_min")
