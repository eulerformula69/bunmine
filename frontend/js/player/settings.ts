import { initializeSettings } from "../core/settings.js";
import { updateManualCardButton } from "./manual-card-update.js";
import { updateFullscreenButtonText } from "./ui.js";
import { updateSubtitleSidebarLabels } from "../subtitles/sidebar-shell.js";
import { candidatePanel } from "./candidate-bindings.js";
import { updateSubtitleSearchPanelLanguage } from "../subtitles/sidebar-actions.js";
import { createMiningModeController } from "./mining-mode.js";

export * from "../core/settings.js";

const miningModeController = createMiningModeController();
initializeSettings({
    onLoaded: () => {
        updateManualCardButton();
        miningModeController.syncFromSettings();
    },
    onLanguageChanged: () => {
        updateSubtitleSidebarLabels();
        candidatePanel.render();
        updateFullscreenButtonText();
        updateSubtitleSearchPanelLanguage();
    }
});
