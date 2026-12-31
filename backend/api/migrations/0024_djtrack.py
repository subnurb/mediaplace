import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("api", "0023_audiofingerprint_styles"),
    ]

    operations = [
        migrations.CreateModel(
            name="DjTrack",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("data", models.JSONField(default=dict)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("track_source", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="dj_tracks", to="api.tracksource")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="dj_tracks", to=settings.AUTH_USER_MODEL)),
            ],
            options={
                "db_table": "dj_tracks",
                "unique_together": {("user", "track_source")},
            },
        ),
    ]
