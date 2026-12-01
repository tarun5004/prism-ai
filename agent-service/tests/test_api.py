import json
import copy
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient


def client():
    from app.config import Settings
    from app.main import create_app

    return TestClient(create_app(Settings(service_token="local-unit-test-service-token-only")))


def headers():
    return {"Authorization": "Bearer local-unit-test-service-token-only"}


def test_review_is_private_and_health_does_not_call_model(request_data):
    with client() as api:
        assert api.get("/health").json()["status"] == "ok"
        assert api.post("/v1/reviews", json=request_data).status_code == 401
        assert api.post("/v1/reviews", headers={"Authorization": "Bearer wrong"}, json=request_data).status_code == 401
        response = api.post("/v1/reviews", headers=headers(), json=request_data)
        assert response.status_code == 503
        assert response.json() == {"errorCode": "MODEL_UNAVAILABLE"}


def test_body_size_and_validation_do_not_echo_private_input(request_data):
    with client() as api:
        request_data["scope"]["repository"] = "../private-sensitive-value"
        response = api.post("/v1/reviews", headers=headers(), json=request_data)
        assert response.status_code == 422
        assert "private-sensitive-value" not in response.text
        body = json.dumps({"private": "x" * (256 * 1024)})
        assert api.post("/v1/reviews", headers=headers(), content=body).status_code == 413
        assert api.post("/v1/reviews", headers={**headers(), "Content-Encoding": "gzip"}, content=b"bad").status_code == 415


def test_actual_api_runs_graph_and_reports_uncertain_without_replay(request_data, caplog):
    from app.config import Settings
    from app.main import create_app
    from app.review.llm_client import ModelUncertain
    from test_graph import ScriptedModel

    for decision, status in [({"action": "finish", "calls": []}, 200), (ModelUncertain(), 504)]:
        model = ScriptedModel([decision])
        with TestClient(create_app(Settings(service_token="local-unit-test-service-token-only", model="scripted"), model)) as api:
            caplog.set_level("INFO", logger="prism.agent")
            response = api.post("/v1/reviews", headers=headers(), json=request_data)
            assert response.status_code == status
            if status == 200:
                assert response.json()["diagnostics"]["provenance"] == "scripted-fixture"
                assert response.json()["diagnostics"]["promptVersion"] == "bounded-review-v3"
                assert response.json()["diagnostics"]["thinkingLevel"] == "provider"
            else:
                assert response.json() == {"errorCode": "MODEL_REQUEST_UNCERTAIN"}
                assert model.requests == ["decide"]
    assert "agent_review" in caplog.text
    assert "return !isDraft" not in caplog.text
    assert "local-unit-test-service-token-only" not in caplog.text


def test_four_concurrent_scopes_keep_graph_tools_and_context_request_local(request_data):
    from app.config import Settings
    from app.main import create_app
    from app.review.llm_client import ModelReply, ModelUncertain
    from test_graph import output

    class ScopedModel:
        provenance = "scripted-fixture"

        def decide(self, request, observations, *, timeout):
            if request.scope.installationId == 4:
                raise ModelUncertain()
            if any("tool" in observation for observation in observations):
                return ModelReply({"action": "finish", "calls": []}, None)
            return ModelReply({"action": "tools", "calls": [{"name": "read_source_window", "arguments": {
                "sourceId": "source-1", "startLine": 1, "endLine": 1}}]}, None)

        def draft(self, request, selected, observations, *, timeout):
            # Same source ID and path in all four requests must resolve to this
            # request's contents, even when the other graphs run concurrently.
            assert len(selected) == 1
            assert selected[0]["code"] == f"// context for installation {request.scope.installationId}"
            result = output()
            result["review"]["summary"] = f"Policy review for installation {request.scope.installationId}."
            return ModelReply(result, None)

    requests = []
    for installation_id in range(1, 5):
        snapshot = copy.deepcopy(request_data)
        snapshot["reviewId"] = f"concurrent-scope-{installation_id}"
        snapshot["scope"]["installationId"] = installation_id
        snapshot["scope"]["repository"] = f"account-{installation_id}/demo"
        snapshot["sources"][0]["code"] = f"// context for installation {installation_id}"
        requests.append(snapshot)

    with TestClient(create_app(Settings(service_token="local-unit-test-service-token-only", model="scripted"), ScopedModel())) as api:
        with ThreadPoolExecutor(max_workers=4) as pool:
            responses = list(pool.map(lambda snapshot: api.post("/v1/reviews", headers=headers(), json=snapshot), requests))
    for snapshot, response in zip(requests, responses):
        if snapshot["scope"]["installationId"] == 4:
            assert response.status_code == 504
            assert response.json() == {"errorCode": "MODEL_REQUEST_UNCERTAIN"}
            continue
        assert response.status_code == 200
        result = response.json()
        assert result["status"] == "completed"
        assert result["reviewId"] == snapshot["reviewId"]
        assert result["scope"] == snapshot["scope"]
        assert result["diagnostics"]["events"][0]["tool"] == "read_source_window"
        assert result["diagnostics"]["events"][0]["status"] == "ok"
        assert result["diagnostics"]["provenance"] == "scripted-fixture"
