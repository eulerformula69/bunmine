from flask import Blueprint, current_app, g, send_from_directory


static_bp = Blueprint("static", __name__)


def render_page(filename):
    frontend_dir = current_app.config["SETTINGS"].frontend_dir
    page = (frontend_dir / filename).read_text(encoding="utf-8")
    if g.get("lan"):
        page = page.replace("<html ", "<html data-lan ", 1)
    settings_modal = (frontend_dir / "settings-modal.html").read_text(encoding="utf-8")
    return current_app.response_class(page.replace("<!-- settings-modal -->", settings_modal), mimetype="text/html")


@static_bp.route("/player")
@static_bp.route("/player.html")
def index():
    return render_page("player.html")


@static_bp.route("/")
@static_bp.route("/library-page")
@static_bp.route("/library.html")
def library_page():
    return render_page("library.html")


@static_bp.route("/dist/<path:path>")
def serve_frontend_build(path):
    settings = current_app.config["SETTINGS"]
    dist_dir = settings.project_dir / "dist"
    return send_from_directory(str(dist_dir), path)


@static_bp.route("/<path:path>")
def serve_file(path):
    frontend_dir = current_app.config["SETTINGS"].frontend_dir
    return send_from_directory(str(frontend_dir), path)
