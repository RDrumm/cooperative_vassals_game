extends GutTest
## Covers ClientConfig: the view refresh interval read from the environment and how strictly its
## value is parsed.


## The client's own interval comes from the CV_REFRESH_SEC environment variable, the name the
## docs give, and is 5 seconds when it is unset or unusable.
func test_client_config_reads_the_refresh_environment_variable() -> void:
	var env_name := "CV_REFRESH_SEC"
	var had := OS.has_environment(env_name)
	var before := OS.get_environment(env_name)
	OS.set_environment(env_name, "2.5")
	assert_eq(ClientConfig.refresh_interval_sec(), 2.5)
	OS.set_environment(env_name, "999")
	assert_eq(ClientConfig.refresh_interval_sec(), 5.0)
	OS.unset_environment(env_name)
	assert_eq(ClientConfig.refresh_interval_sec(), 5.0)
	if had:
		OS.set_environment(env_name, before)


## ClientConfig reads CV_REFRESH_SEC strictly: a plain number from 0.5 to 60 is used, anything
## else is 5.
func test_client_config_parses_refresh_sec() -> void:
	assert_eq(ClientConfig.parse_refresh_sec("2.5"), 2.5)
	assert_eq(ClientConfig.parse_refresh_sec(" 0.5 "), 0.5)
	assert_eq(ClientConfig.parse_refresh_sec("60"), 60.0)
	for bad: String in ["", "abc", "0.4", "0", "-1", "60.1", "1e9", "nan", "inf", "-inf", "5s", "1,5"]:
		var parsed := ClientConfig.parse_refresh_sec(bad)
		assert_eq(parsed, ClientConfig.REFRESH_INTERVAL_SEC, "'%s' falls back" % bad)
