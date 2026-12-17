import { initializeSettings } from "../core/settings.js";
import { updateManualCardButton } from "./manual-card-update.js";
import { updateFullscreenButtonText } from "./ui.js";
import { updateSubtitleSidebarLabels } from "../subtitles/sidebar-shell.js";
import { candidatePanel } from "./candidate-bindings.js";
import { updateSubtitleSearchPanelLanguage } from "../subtitles/sidebar-actions.js";

export * from "../core/settings.js";

initializeSettings({
    onLoaded: updateManualCardButton,
    onLanguageChanged: () => {
        updateSubtitleSidebarLabels();
        candidatePanel.render();
        updateFullscreenButtonText();
        updateSubtitleSearchPanelLanguage();
    }
});
