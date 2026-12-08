from pathlib import Path


def test_readme_documents_current_local_and_container_contracts() -> None:
    readme = Path(__file__).parents[1].joinpath("README.md").read_text(encoding="utf-8")
    quick_start = readme.split("## Quick Start Guide", maxsplit=1)[1].split(
        "## API Route Overview", maxsplit=1
    )[0]
    docker = quick_start.split("### Path A:", maxsplit=1)[1].split(
        "### Path B:", maxsplit=1
    )[0]
    local = quick_start.split("### Path B:", maxsplit=1)[1]

    assert "APP_PORT" in docker and "default `80`" in docker
    assert "8000" in docker and "internal" in docker.lower()
    assert "http://localhost/healthz" in docker
    assert "backend container's internal healthcheck" in docker.lower()
    assert "python3.12 -m venv .venv" not in local
    assert "uv creates the project .venv automatically" in local
    assert "SHOW_DOCS" in quick_start and "disabled by default" in quick_start.lower()
    assert "to opt in" in quick_start.lower()
    assert "docker-compose.local.yml" in quick_start and "127.0.0.1" in quick_start
    assert "uv sync --locked --extra dev --python 3.12" in local
    assert "http://localhost:3000" in local
    assert "SHOW_DOCS" in local and 'SHOW_DOCS: "true"' in docker
    assert "http://localhost:8000/docs" not in docker
    assert "http://localhost:8000/docs" not in docker
    assert "http://localhost:8000/healthz" in docker


if __name__ == "__main__":
    test_readme_documents_current_local_and_container_contracts()
    print("README workflow contract assertions passed")
