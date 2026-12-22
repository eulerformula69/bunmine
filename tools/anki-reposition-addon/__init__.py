"""Register Bunmine's Reposition actions on the installed AnkiConnect add-on."""
import sys

from aqt import gui_hooks
from . import schedule, snapshot


def register():
    module = sys.modules.get("2055492159")
    if module is None:
        return
    connect = module.AnkiConnect

    @module.util.api()
    def bunmineRepositionPreview(self, expected):
        col = self.collection()
        return self.window().taskman.run_in_background(lambda: schedule.preview(col, expected)).result()

    @module.util.api()
    def bunmineRepositionApply(self, expected, token):
        col = self.collection()
        result, changes = self.window().taskman.run_in_background(lambda: schedule.apply(col, expected, token)).result()
        if changes is not None:
            gui_hooks.operation_did_execute(changes.changes, None)
            self.window().update_undo_actions()
        return result

    @module.util.api()
    def bunmineVocabularySnapshot(self, notes):
        col = self.collection()
        return self.window().taskman.run_in_background(lambda: snapshot.snapshot(col, notes)).result()

    connect.bunmineVocabularySnapshot = bunmineVocabularySnapshot
    connect.bunmineRepositionPreview = bunmineRepositionPreview
    connect.bunmineRepositionApply = bunmineRepositionApply


register()
gui_hooks.profile_did_open.append(register)
