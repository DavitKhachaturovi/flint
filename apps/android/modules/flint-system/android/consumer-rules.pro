# WorkManager's database (background sync, MOB-13) is made by name: without its constructor, which
# shrinking takes out, the released app stops at its start (found 28 Dec 2026).
-keep class * extends androidx.room.RoomDatabase { <init>(); }
