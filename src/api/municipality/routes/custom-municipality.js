module.exports = {
  routes: [
    {
      method: "GET",
      path: "/municipalities/simple",
      handler: "municipality.simpleFindMunicipalities",
    },
    {
      method: "GET",
      path: "/municipalities/:id/owner-candidates",
      handler: "municipality.ownerCandidates",
    },
  ],
};
