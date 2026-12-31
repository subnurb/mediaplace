from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("api", "0022_merge_20260316_0804"),
    ]

    operations = [
        migrations.AddField(
            model_name="audiofingerprint",
            name="styles",
            field=models.JSONField(default=list),
        ),
    ]
