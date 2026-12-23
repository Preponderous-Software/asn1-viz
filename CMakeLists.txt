cmake_minimum_required(VERSION 3.24)
project(asn1_viz VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# The extractor needs the asn1c fork (autotools) and GNU ld's --wrap, so it is
# a Linux build. The viewer reads the asn1-layout/1 and asn1-schema/1 files in
# datasets/, so it builds anywhere Strata does (Linux, Windows, browser).
set(_asn1viz_asn1c_default OFF)
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND NOT EMSCRIPTEN)
  set(_asn1viz_asn1c_default ON)
endif()
option(ASN1VIZ_WITH_ASN1C "Fetch and build the pinned asn1c fork, the extractor and the schema walker (Linux)"
       ${_asn1viz_asn1c_default})
option(ASN1VIZ_WITH_STRATA "Build the desktop viewer on Strata" ON)
option(ASN1VIZ_WEB "Build the browser viewer (Emscripten + Strata's WebGL 2 backend)" OFF)
option(ASN1VIZ_BUILD_TESTS "Build the test suite" ON)
option(ASN1VIZ_WARNINGS_AS_ERRORS "Treat compiler warnings as errors" OFF)

if(EMSCRIPTEN)
  # Strata compiles C++ exceptions as wasm exceptions; everything in one .wasm must match.
  add_compile_options("$<$<COMPILE_LANGUAGE:CXX>:-fwasm-exceptions>")
  add_link_options(-fwasm-exceptions -sALLOW_MEMORY_GROWTH=1)
  if(ASN1VIZ_WITH_STRATA)
    message(FATAL_ERROR "ASN1VIZ_WITH_STRATA builds the desktop viewer: use -DASN1VIZ_WITH_STRATA=OFF -DASN1VIZ_WEB=ON")
  endif()
endif()
if(ASN1VIZ_WEB AND NOT EMSCRIPTEN)
  message(FATAL_ERROR "ASN1VIZ_WEB needs Emscripten (emcmake cmake ...)")
endif()

function(asn1viz_warnings target)
  if(MSVC)
    target_compile_options(${target} PRIVATE /W4)
    if(ASN1VIZ_WARNINGS_AS_ERRORS)
      target_compile_options(${target} PRIVATE /WX)
    endif()
  else()
    target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic -Wshadow)
    if(ASN1VIZ_WARNINGS_AS_ERRORS)
      target_compile_options(${target} PRIVATE -Werror)
    endif()
  endif()
endfunction()

# ---------------------------------------------------------------- the model (no engine)
# Readers for the two document formats and the geometry built from them. No
# engine and no GPU, so these build and test everywhere in seconds.
add_library(asn1viz_model STATIC
  src/model/json.cpp
  src/model/layout.cpp
  src/model/schema.cpp
  src/model/compile.cpp
  src/model/compare.cpp
  src/scene/camera.cpp
  src/scene/mesh.cpp
  src/scene/strip.cpp
  src/scene/city.cpp
  src/scene/replay.cpp
  src/scene/compile_city.cpp
  src/scene/compare_city.cpp)
target_include_directories(asn1viz_model PUBLIC src)
asn1viz_warnings(asn1viz_model)

if(ASN1VIZ_BUILD_TESTS)
  enable_testing()
  foreach(t json mesh camera layout strip schema city compile replay compare)
    add_executable(test_${t} tests/test_${t}.cpp)
    target_link_libraries(test_${t} PRIVATE asn1viz_model)
    target_include_directories(test_${t} PRIVATE tests)
    asn1viz_warnings(test_${t})
    if(EMSCRIPTEN)
      target_link_options(test_${t} PRIVATE -sNODERAWFS=1)
    endif()
    add_test(NAME ${t} COMMAND test_${t} "${CMAKE_CURRENT_SOURCE_DIR}")
  endforeach()
  # The browser page's arcade milestones (web/shell.html), run under Node.
  find_program(ASN1VIZ_NODE NAMES node nodejs)
  if(ASN1VIZ_NODE)
    add_test(NAME web_milestones COMMAND "${ASN1VIZ_NODE}" "${CMAKE_CURRENT_SOURCE_DIR}/tests/milestones.cjs")
  endif()
endif()

# ---------------------------------------------------------------- the asn1c fork, extractors, datasets
if(ASN1VIZ_WITH_ASN1C)
  include(cmake/Asn1cFork.cmake)
  set(ASN1VIZ_DATASETS_OUT "${CMAKE_BINARY_DIR}/datasets")

  # The test module (tests/fixtures/demo.asn1): every structural element PER
  # writes, in 107 UPER bits.
  asn1viz_add_extractor(demo PDU Msg SCHEMAS "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/demo.asn1"
                        FLAGS -fcompound-names)
  set(DEMO_LAYOUT "${ASN1VIZ_DATASETS_OUT}/demo/msg.layout.json")
  add_custom_command(OUTPUT "${DEMO_LAYOUT}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/demo"
    COMMAND asn1-viz-extract-demo --value "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/demo-msg.xer"
            --value-codec xer --schema demo.asn1 --out "${DEMO_LAYOUT}"
    DEPENDS asn1-viz-extract-demo tests/fixtures/demo-msg.xer
    COMMENT "Laying out the demo message")

  # PKIX (RFC 3280): the modules are extracted from the pinned fork's copy of
  # rfc3280.txt; the value is the fork's sample certificate (DER).
  asn1viz_rfc_modules(PKIX_MODULES "${ASN1C_SOURCE_DIR}/examples/rfc3280.txt" "${CMAKE_BINARY_DIR}/schemas/pkix")
  asn1viz_add_extractor(pkix PDU Certificate SCHEMAS ${PKIX_MODULES} FLAGS -fcompound-names -fwide-types)
  set(PKIX_SAMPLES "${ASN1C_SOURCE_DIR}/examples/sample.source.PKIX1")
  set(PKIX_LAYOUT "${ASN1VIZ_DATASETS_OUT}/pkix/certificate.layout.json")
  set(_pkix_schema_args "")
  foreach(m IN LISTS PKIX_MODULES)
    list(APPEND _pkix_schema_args --schema "${m}")
  endforeach()
  add_custom_command(OUTPUT "${PKIX_LAYOUT}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/pkix"
    COMMAND asn1-viz-extract-pkix --value "${PKIX_SAMPLES}/sample-Certificate-1.der" --value-codec der
            ${_pkix_schema_args} --out "${PKIX_LAYOUT}"
    DEPENDS asn1-viz-extract-pkix
    COMMENT "Laying out the PKIX sample certificate")

  # The canonical-UPER overlay (RFC 0023 G4): the same certificate with its
  # serialNumber widened by one redundant octet (non-canonical, X.691
  # 11.3.6), imported and checked by the fork's strict canonical decoder.
  add_executable(asn1-viz-widen-integer tools/widen_integer.cpp)
  target_link_libraries(asn1-viz-widen-integer PRIVATE asn1viz_model)
  asn1viz_warnings(asn1-viz-widen-integer)
  set(PKIX_NONCANONICAL_PER "${ASN1VIZ_DATASETS_OUT}/pkix/sample-Certificate-1-noncanonical.per")
  set(PKIX_CANONICAL_LAYOUT "${ASN1VIZ_DATASETS_OUT}/pkix/certificate-canonical.layout.json")
  add_custom_command(OUTPUT "${PKIX_NONCANONICAL_PER}"
    COMMAND asn1-viz-widen-integer "${PKIX_LAYOUT}" 0 Certificate.tbsCertificate.serialNumber "${PKIX_NONCANONICAL_PER}"
    DEPENDS asn1-viz-widen-integer "${PKIX_LAYOUT}"
    COMMENT "Making a non-canonical copy of the sample certificate's UPER")
  add_custom_command(OUTPUT "${PKIX_CANONICAL_LAYOUT}"
    COMMAND asn1-viz-extract-pkix --value "${PKIX_SAMPLES}/sample-Certificate-1.der" --value-codec der --codecs uper
            ${_pkix_schema_args} --import "${PKIX_NONCANONICAL_PER}" --canonical --out "${PKIX_CANONICAL_LAYOUT}"
    DEPENDS asn1-viz-extract-pkix "${PKIX_NONCANONICAL_PER}"
    COMMENT "Laying out the non-canonical certificate against the canonical one")

  # The schema walker (RFC 0024 C1): asn1c's own parser and fixer, walked.
  add_executable(asn1-viz-schema schema/walk.c schema/schema_walk.c)
  target_link_libraries(asn1-viz-schema PRIVATE asn1c::fix asn1c::parser asn1c::common)
  target_compile_definitions(asn1-viz-schema PRIVATE ASN1VIZ_ASN1C_COMMIT="${ASN1VIZ_ASN1C_REF}")

  # The compilation trace (RFC 0034 K0): one asn1c run, stage by stage, as
  # asn1-compile/1, plus the same walk as asn1-schema/1 with codeBytes filled.
  # The PKIX and demo schema.json files come from this tool.
  add_executable(asn1-viz-compile-trace compile/trace.c schema/schema_walk.c)
  target_include_directories(asn1-viz-compile-trace PRIVATE schema)
  target_link_libraries(asn1-viz-compile-trace PRIVATE asn1c::compiler asn1c::fix asn1c::print asn1c::parser
                                                       asn1c::common)
  target_compile_definitions(asn1-viz-compile-trace PRIVATE ASN1VIZ_ASN1C_COMMIT="${ASN1VIZ_ASN1C_REF}"
                                                            _DEFAULT_SOURCE _GNU_SOURCE)
  asn1viz_warnings(asn1-viz-compile-trace)
  set(PKIX_SCHEMA "${ASN1VIZ_DATASETS_OUT}/pkix/schema.json")
  set(PKIX_COMPILE "${ASN1VIZ_DATASETS_OUT}/pkix/compile.json")
  add_custom_command(OUTPUT "${PKIX_COMPILE}" "${PKIX_SCHEMA}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/pkix"
    COMMAND asn1-viz-compile-trace -S "${ASN1C_SOURCE_DIR}/skeletons" --out "${PKIX_COMPILE}"
            --schema-out "${PKIX_SCHEMA}" ${PKIX_MODULES}
    DEPENDS asn1-viz-compile-trace
    COMMENT "Tracing asn1c over the PKIX modules")
  set(DEMO_SCHEMA "${ASN1VIZ_DATASETS_OUT}/demo/schema.json")
  set(DEMO_COMPILE "${ASN1VIZ_DATASETS_OUT}/demo/compile.json")
  add_custom_command(OUTPUT "${DEMO_COMPILE}" "${DEMO_SCHEMA}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/demo"
    COMMAND asn1-viz-compile-trace -S "${ASN1C_SOURCE_DIR}/skeletons" --out "${DEMO_COMPILE}"
            --schema-out "${DEMO_SCHEMA}" "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/demo.asn1"
    DEPENDS asn1-viz-compile-trace tests/fixtures/demo.asn1
    COMMENT "Tracing asn1c over the demo module")
  # Compare mode's pairs (RFC 0034 G4): the same pin with one flag changed,
  # so the difference is that flag's. The demo without OER (what OER costs
  # per type; the browser page's comparison) and PKIX with -fwide-types (the
  # flag the PKIX layouts are built with; growth and shrinkage both).
  set(DEMO_COMPARE "${ASN1VIZ_DATASETS_OUT}/demo/compile-no-gen-OER.json")
  add_custom_command(OUTPUT "${DEMO_COMPARE}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/demo"
    COMMAND asn1-viz-compile-trace -S "${ASN1C_SOURCE_DIR}/skeletons" --out "${DEMO_COMPARE}"
            --schema-name schema.json --flag -no-gen-OER "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/demo.asn1"
    DEPENDS asn1-viz-compile-trace tests/fixtures/demo.asn1
    COMMENT "Tracing asn1c -no-gen-OER over the demo module")
  set(PKIX_COMPARE "${ASN1VIZ_DATASETS_OUT}/pkix/compile-fwide-types.json")
  add_custom_command(OUTPUT "${PKIX_COMPARE}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/pkix"
    COMMAND asn1-viz-compile-trace -S "${ASN1C_SOURCE_DIR}/skeletons" --out "${PKIX_COMPARE}"
            --schema-name schema.json --flag -fwide-types ${PKIX_MODULES}
    DEPENDS asn1-viz-compile-trace
    COMMENT "Tracing asn1c -fwide-types over the PKIX modules")
  # The recursion demo (RFC 0024 OQ3): the fork's richest circular test schema.
  set(ASN1C_COMPILER_TESTS "${ASN1C_SOURCE_DIR}/tests/tests-asn1c-compiler")
  set(RECURSION_SCHEMA "${ASN1VIZ_DATASETS_OUT}/recursion/schema.json")
  add_custom_command(OUTPUT "${RECURSION_SCHEMA}"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/recursion"
    COMMAND asn1-viz-schema --out "${RECURSION_SCHEMA}" "${ASN1C_COMPILER_TESTS}/92-circular-loops-OK.asn1"
    DEPENDS asn1-viz-schema
    COMMENT "Walking 92-circular-loops-OK.asn1")

  add_custom_target(datasets ALL DEPENDS "${DEMO_LAYOUT}" "${PKIX_LAYOUT}" "${PKIX_CANONICAL_LAYOUT}"
                                          "${PKIX_SCHEMA}" "${RECURSION_SCHEMA}"
                                          "${PKIX_COMPILE}" "${DEMO_COMPILE}" "${DEMO_SCHEMA}"
                                          "${DEMO_COMPARE}" "${PKIX_COMPARE}")
  # Copies the regenerated, redistributable datasets into datasets/ (commit them).
  add_custom_target(update-datasets
    COMMAND ${CMAKE_COMMAND} -E copy "${PKIX_LAYOUT}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/certificate.layout.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${DEMO_LAYOUT}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/demo/msg.layout.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${PKIX_CANONICAL_LAYOUT}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/certificate-canonical.layout.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${PKIX_SCHEMA}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/schema.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${PKIX_COMPILE}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/compile.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${DEMO_SCHEMA}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/demo/schema.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${DEMO_COMPILE}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/demo/compile.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${DEMO_COMPARE}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/demo/compile-no-gen-OER.json"
    COMMAND ${CMAKE_COMMAND} -E copy "${PKIX_COMPARE}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/compile-fwide-types.json"
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_CURRENT_SOURCE_DIR}/datasets/recursion"
    COMMAND ${CMAKE_COMMAND} -E copy "${RECURSION_SCHEMA}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/recursion/schema.json"
    DEPENDS datasets)

  if(ASN1VIZ_BUILD_TESTS)
    # The pinned compiler parses and fixes the test module.
    add_test(NAME asn1c_parses_fixture
             COMMAND "${ASN1C_EXECUTABLE}" -E -F "${CMAKE_CURRENT_SOURCE_DIR}/tests/fixtures/demo.asn1")
    # The extractor's layouts: the demo's spans as the RFC's spike measured
    # them, and the PKIX encodings byte for byte equal to the fork's samples.
    add_executable(test_extractor tests/test_extractor.cpp)
    target_link_libraries(test_extractor PRIVATE asn1viz_model)
    target_include_directories(test_extractor PRIVATE tests)
    asn1viz_warnings(test_extractor)
    add_test(NAME extractor COMMAND test_extractor "${DEMO_LAYOUT}" "${PKIX_LAYOUT}"
             "${PKIX_SAMPLES}/sample-Certificate-1.per" "${PKIX_SAMPLES}/sample-Certificate-1.aper")
    # The decoder side on the fork's own canonical sample: it lays out exactly
    # as the encoder side does, and the strict canonical check accepts it.
    set(PKIX_IMPORTED_LAYOUT "${ASN1VIZ_DATASETS_OUT}/pkix/imported-sample.layout.json")
    add_custom_command(OUTPUT "${PKIX_IMPORTED_LAYOUT}"
      COMMAND ${CMAKE_COMMAND} -E make_directory "${ASN1VIZ_DATASETS_OUT}/pkix"
      COMMAND asn1-viz-extract-pkix --value "${PKIX_SAMPLES}/sample-Certificate-1.der" --value-codec der --codecs uper
              --import "${PKIX_SAMPLES}/sample-Certificate-1.per" --canonical --out "${PKIX_IMPORTED_LAYOUT}"
      DEPENDS asn1-viz-extract-pkix)
    add_custom_target(imported-sample ALL DEPENDS "${PKIX_IMPORTED_LAYOUT}")
    add_executable(test_canonical tests/test_canonical.cpp)
    target_link_libraries(test_canonical PRIVATE asn1viz_model)
    target_include_directories(test_canonical PRIVATE tests)
    asn1viz_warnings(test_canonical)
    add_test(NAME canonical COMMAND test_canonical "${PKIX_IMPORTED_LAYOUT}" "${PKIX_CANONICAL_LAYOUT}")
    # The committed PKIX layout is what the pinned fork produces today.
    add_test(NAME pkix_layout_up_to_date
             COMMAND ${CMAKE_COMMAND} -E compare_files "${PKIX_LAYOUT}"
                     "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/certificate.layout.json")
    add_test(NAME pkix_canonical_layout_up_to_date
             COMMAND ${CMAKE_COMMAND} -E compare_files "${PKIX_CANONICAL_LAYOUT}"
                     "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/certificate-canonical.layout.json")
    add_test(NAME pkix_schema_up_to_date
             COMMAND ${CMAKE_COMMAND} -E compare_files "${PKIX_SCHEMA}" "${CMAKE_CURRENT_SOURCE_DIR}/datasets/pkix/schema.json")
    # The committed compilation traces (and their schema walks) are what the
    # pinned fork produces today: an asn1c.ref bump that changes the fixer's
    # debug text, the printer or the code generator fails here, and the
    # golden counts in test_compile say what changed.
    foreach(_ds pkix demo)
      foreach(_f compile schema)
        if(_ds STREQUAL "pkix" AND _f STREQUAL "schema")
          continue()  # pkix_schema_up_to_date above
        endif()
        # diff -u, so a failure shows which counts moved.
        add_test(NAME ${_ds}_${_f}_up_to_date
                 COMMAND diff -u "${CMAKE_CURRENT_SOURCE_DIR}/datasets/${_ds}/${_f}.json"
                         "${ASN1VIZ_DATASETS_OUT}/${_ds}/${_f}.json")
      endforeach()
    endforeach()
    foreach(_f demo/compile-no-gen-OER pkix/compile-fwide-types)
      string(REPLACE "/" "_" _name "${_f}")
      add_test(NAME ${_name}_up_to_date
               COMMAND diff -u "${CMAKE_CURRENT_SOURCE_DIR}/datasets/${_f}.json" "${ASN1VIZ_DATASETS_OUT}/${_f}.json")
    endforeach()
    # The golden counts, measured on the freshly generated traces.
    add_test(NAME compile_golden_generated COMMAND test_compile "${CMAKE_BINARY_DIR}")
    add_test(NAME compare_golden_generated COMMAND test_compare "${CMAKE_BINARY_DIR}")
    add_test(NAME recursion_schema_up_to_date
             COMMAND ${CMAKE_COMMAND} -E compare_files "${RECURSION_SCHEMA}"
                     "${CMAKE_CURRENT_SOURCE_DIR}/datasets/recursion/schema.json")
    # RFC 0024 C1's gate: the fork's three recursion tests show their cycles.
    foreach(t 43-recursion-OK 73-circular-OK 92-circular-loops-OK)
      add_test(NAME walk_${t} COMMAND asn1-viz-schema --out "${ASN1VIZ_DATASETS_OUT}/${t}.schema.json"
                                      "${ASN1C_COMPILER_TESTS}/${t}.asn1")
    endforeach()
    set_tests_properties(walk_43-recursion-OK PROPERTIES PASS_REGULAR_EXPRESSION "4 references .* 3 recursive groups")
    set_tests_properties(walk_73-circular-OK PROPERTIES PASS_REGULAR_EXPRESSION "6 references .* 1 recursive groups")
    set_tests_properties(walk_92-circular-loops-OK PROPERTIES PASS_REGULAR_EXPRESSION "30 references .* 3 recursive groups")
    add_test(NAME demo_layout_up_to_date
             COMMAND ${CMAKE_COMMAND} -E compare_files "${DEMO_LAYOUT}"
                     "${CMAKE_CURRENT_SOURCE_DIR}/datasets/demo/msg.layout.json")
  endif()
endif()

# ---------------------------------------------------------------- the viewer on Strata
# Strata is fetched at the commit in strata.ref, or taken from a local
# checkout with -DFETCHCONTENT_SOURCE_DIR_STRATA=<path>.
if(ASN1VIZ_WITH_STRATA OR ASN1VIZ_WEB)
  include(FetchContent)
  file(READ "${CMAKE_CURRENT_SOURCE_DIR}/strata.ref" ASN1VIZ_STRATA_REF_DEFAULT)
  string(STRIP "${ASN1VIZ_STRATA_REF_DEFAULT}" ASN1VIZ_STRATA_REF_DEFAULT)
  set(ASN1VIZ_STRATA_REF "${ASN1VIZ_STRATA_REF_DEFAULT}" CACHE STRING "Strata git ref (a full commit SHA)")
  set(STRATA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
  set(STRATA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
  set(STRATA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(STRATA_WITH_SIM OFF CACHE BOOL "" FORCE)
  FetchContent_Declare(strata
    GIT_REPOSITORY https://github.com/Preponderous-Software/strata.git
    GIT_TAG ${ASN1VIZ_STRATA_REF})
  FetchContent_MakeAvailable(strata)

  add_library(asn1viz_view STATIC src/view/shell.cpp src/view/strip_view.cpp src/view/city_view.cpp src/view/compile_view.cpp
              src/view/compare_view.cpp
              src/view/open.cpp)
  target_include_directories(asn1viz_view PUBLIC src)
  target_link_libraries(asn1viz_view PUBLIC asn1viz_model strata::static)
  asn1viz_warnings(asn1viz_view)
endif()

if(ASN1VIZ_WITH_STRATA)
  add_executable(asn1-viz app/main.cpp)
  target_link_libraries(asn1-viz PRIVATE asn1viz_view)
  target_compile_definitions(asn1-viz PRIVATE ASN1VIZ_VERSION="${PROJECT_VERSION}")
  asn1viz_warnings(asn1-viz)
endif()

# emcmake cmake -S . -B build-web -DASN1VIZ_WITH_STRATA=OFF -DASN1VIZ_WEB=ON: the
# page is asn1-viz.html + .js + .wasm, with the committed datasets built in
# (nothing is compiled in the page).
if(ASN1VIZ_WEB)
  add_executable(asn1-viz-web app/web_main.cpp)
  target_link_libraries(asn1-viz-web PRIVATE asn1viz_view)
  asn1viz_warnings(asn1-viz-web)
  set_target_properties(asn1-viz-web PROPERTIES OUTPUT_NAME asn1-viz SUFFIX ".html")
  file(GLOB_RECURSE ASN1VIZ_WEB_DATA CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/datasets/*.json")
  target_link_options(asn1-viz-web PRIVATE
    -sSTACK_SIZE=1MB
    "-sEXPORTED_FUNCTIONS=_main,_asn1viz_open,_asn1viz_resize,_asn1viz_key,_asn1viz_zoom,_asn1viz_click,_asn1viz_status,_asn1viz_bench_view,_asn1viz_seek,_asn1viz_compare"
    -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,FS
    # Not built in: the PKIX compile trace (1.4 MB) and the demo's comparison
    # trace, which the page fetches (pkix-compile.json and
    # demo-compile-no-gen-OER.json, beside the page) only when they are
    # wanted; PKIX's comparison trace is for the desktop only.
    "--exclude-file=*/pkix/compile.json"
    "--exclude-file=*/demo/compile-no-gen-OER.json"
    "--exclude-file=*/pkix/compile-fwide-types.json"
    "--embed-file=${CMAKE_CURRENT_SOURCE_DIR}/datasets@/datasets"
    "--shell-file=${CMAKE_CURRENT_SOURCE_DIR}/web/shell.html")
  set_property(TARGET asn1-viz-web APPEND PROPERTY LINK_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/web/shell.html" ${ASN1VIZ_WEB_DATA})
  # The loading shell (web/strata-kit, vendored from Strata) and its bridge go
  # inline into the page, with the download's size (web/strata_page.cmake).
  set_property(TARGET asn1-viz-web APPEND PROPERTY LINK_DEPENDS
    "${CMAKE_CURRENT_SOURCE_DIR}/web/strata-kit/strata-loader.js"
    "${CMAKE_CURRENT_SOURCE_DIR}/web/strata-boot.js")
  add_custom_command(TARGET asn1-viz-web POST_BUILD
    COMMAND "${CMAKE_COMMAND}" "-DHTML=$<TARGET_FILE:asn1-viz-web>"
            "-DWASM=$<TARGET_FILE_DIR:asn1-viz-web>/$<TARGET_FILE_BASE_NAME:asn1-viz-web>.wasm"
            "-DWEB=${CMAKE_CURRENT_SOURCE_DIR}/web" -P "${CMAKE_CURRENT_SOURCE_DIR}/web/strata_page.cmake"
    VERBATIM)
  # The page's ?bench mode (web/bench.js) is served next to it.
  configure_file(web/bench.js "${CMAKE_CURRENT_BINARY_DIR}/bench.js" COPYONLY)
  # The traces the page fetches on demand (see above).
  configure_file(datasets/pkix/compile.json "${CMAKE_CURRENT_BINARY_DIR}/pkix-compile.json" COPYONLY)
  configure_file(datasets/demo/compile-no-gen-OER.json "${CMAKE_CURRENT_BINARY_DIR}/demo-compile-no-gen-OER.json" COPYONLY)
endif()
